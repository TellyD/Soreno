use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    header::ACCEPT_ENCODING,
    redirect::Policy,
    Client, StatusCode, Url,
};
use soreno_cli::message::DESIGN_ASSET_LIMIT;
use std::{
    net::{IpAddr, ToSocketAddrs},
    sync::Arc,
    time::Duration,
};

pub(super) const INVALID_URL: &str = "Use a direct public HTTPS image URL without credentials.";
const TOO_LARGE: &str = "Design assets are limited to 32 MiB.";

// Literal IPs bypass the connector's DNS resolver, including on redirects.
fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.domain().is_some_and(|host| {
            let host = host.trim_end_matches('.');
            host.contains('.') && !host.ends_with(".localhost") && !host.ends_with(".local")
        })
}

fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && !matches!(
                    ip.octets(),
                    [0 | 224.., ..]
                        | [100, 64..=127, ..]
                        | [192, 0, 0, _]
                        | [192, 88, 99, _]
                        | [198, 18..=19, ..]
                )
        }
        // Global unicast only, excluding special-purpose, documentation and 6to4 ranges.
        IpAddr::V6(ip) => {
            matches!(ip.segments()[0], 0x2000..=0x3fff)
                && !matches!(
                    ip.segments(),
                    [0x2001, 0..=0x1ff | 0xdb8, ..] | [0x2002, ..] | [0x3fff, 0..=0xfff, ..]
                )
        }
    }
}

struct PublicDns;

impl Resolve for PublicDns {
    fn resolve(&self, name: Name) -> Resolving {
        // Filter the actual connection addresses, not a separate lookup vulnerable to rebinding.
        Box::pin(async move {
            let addresses =
                tauri::async_runtime::spawn_blocking(move || (name.as_str(), 0).to_socket_addrs())
                    .await??;
            Ok(Box::new(addresses.filter(|addr| public(addr.ip()))) as Addrs)
        })
    }
}

pub(super) async fn download(raw: &str) -> Result<Vec<u8>, String> {
    let url = Url::parse(raw).ok().filter(allowed).ok_or(INVALID_URL)?;
    let client = client().map_err(|error| error.to_string())?;
    fetch(&client, url, DESIGN_ASSET_LIMIT).await
}

fn client() -> reqwest::Result<Client> {
    Client::builder()
        .no_proxy()
        .dns_resolver(Arc::new(PublicDns))
        .referer(false)
        .redirect(Policy::custom(|hop| {
            if hop.previous().len() <= 5 && allowed(hop.url()) {
                hop.follow()
            } else {
                hop.stop()
            }
        }))
        .user_agent(concat!(
            "Soreno/",
            env!("CARGO_PKG_VERSION"),
            " (+",
            env!("CARGO_PKG_HOMEPAGE"),
            ")"
        ))
        .timeout(Duration::from_secs(20))
        .build()
}

async fn fetch(client: &Client, url: Url, limit: usize) -> Result<Vec<u8>, String> {
    // reqwest is built without decompression: compressed bytes would fail the image signature check.
    let response = client
        .get(url)
        .header(ACCEPT_ENCODING, "identity")
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "Image download timed out."
            } else {
                "Could not reach the public HTTPS image."
            }
        })?;
    read_image(response, limit).await
}

async fn read_image(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    if !response.status().is_success() || response.status() == StatusCode::PARTIAL_CONTENT {
        return Err(format!(
            "Image download failed (HTTP {}).",
            response.status()
        ));
    }
    let size = response.content_length().unwrap_or(0);
    if size > limit as u64 {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Image download interrupted.")?
    {
        if chunk.len() > limit - bytes.len() {
            return Err(TOO_LARGE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
    };

    // Plain HTTP and a literal IP skip TLS and the DNS filter: only the configured client is tested.
    fn serve(response: impl FnOnce(&Url) -> String) -> (Url, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let url = Url::parse(&format!("http://{address}/image")).unwrap();
        let response = response(&url);
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            drop(listener);
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let request = BufReader::new(&stream)
                .take(16 * 1024)
                .lines()
                .map_while(Result::ok)
                .take_while(|line| !line.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            stream.write_all(response.as_bytes()).ok();
            request.to_ascii_lowercase()
        });
        (url, server)
    }

    #[test]
    fn the_client_counts_bodies_without_length_and_asks_for_uncompressed_bytes() {
        let body = |_: &Url| "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n0123456789".to_string();
        let client = client().unwrap();
        let (url, server) = serve(body);
        let fetched = tauri::async_runtime::block_on(fetch(&client, url, 10));
        assert_eq!(fetched.unwrap(), b"0123456789");
        let request = server.join().unwrap();
        assert!(request.contains("accept-encoding: identity"), "{request}");
        let (url, server) = serve(body);
        let fetched = tauri::async_runtime::block_on(fetch(&client, url, 9));
        assert_eq!(fetched.unwrap_err(), TOO_LARGE);
        server.join().unwrap();
    }

    #[test]
    fn the_client_does_not_follow_a_redirect_to_a_local_address() {
        let (url, server) = serve(|url| {
            format!(
                "HTTP/1.1 302 Found\r\nLocation: {}\r\n\
                 Content-Length: 0\r\nConnection: close\r\n\r\n",
                url.join("followed").unwrap()
            )
        });
        let fetched = tauri::async_runtime::block_on(fetch(&client().unwrap(), url, 10));
        // Following it would hit the closed port: a network error, not the redirect status.
        let error = fetched.unwrap_err();
        assert!(error.contains("302"), "{error}");
        server.join().unwrap();
    }

    #[test]
    fn downloads_preserve_bytes_and_refuse_http_errors_and_oversized_images() {
        let image = b"\xff\xd8\xff\0";
        let read = |status| {
            let response = tauri::http::Response::builder()
                .status(status)
                .body(image.as_slice())
                .unwrap();
            reqwest::Response::from(response)
        };
        tauri::async_runtime::block_on(async {
            assert_eq!(read_image(read(200), 4).await.unwrap(), image);
            assert!(read_image(read(200), 3).await.is_err());
            assert!(read_image(read(206), 4).await.is_err());
            assert!(read_image(read(404), 4).await.is_err());
            assert!(read_image(read(302), 4).await.is_err());
        });
    }

    #[test]
    fn only_public_https_destinations_are_allowed_for_images_and_redirects() {
        assert!(allowed(
            &Url::parse("https://cdn.example.org/p?w=600&fit=crop").unwrap()
        ));
        for url in [
            "file:///image.png",
            "http://example.org",
            "https://user:pass@example.org",
            "https://example.org:8080",
            "https://localhost",
            "https://printer.local.",
            "https://2130706433",
            "https://[::ffff:127.0.0.1]",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()), "{url}");
        }
        for ip in ["1.1.1.1", "2606:4700:4700::1111"] {
            assert!(public(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "0.0.0.0",
            "10.0.0.1",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "192.168.1.1",
            "224.0.0.1",
            "::1",
            "::ffff:127.0.0.1",
            "fc00::1",
            "fe80::1",
            "64:ff9b::a00:1",
            "2002:7f00:1::1",
        ] {
            assert!(!public(ip.parse().unwrap()), "{ip}");
        }
    }
}
