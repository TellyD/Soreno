//! `soreno://open?host=…&user=…&port=…&path=…&name=…` links, e.g. a devbox dashboard's "Open with".
//! The link only prefills the new SSH project form: any web page can trigger it.

use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Url};

use crate::ssh::SshConnection;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SshProjectLink {
    ssh: SshConnection,
    path: String,
    name: Option<String>,
}

/// The last opened link: the app may be launched by it before the frontend listens.
static PENDING: Mutex<Option<SshProjectLink>> = Mutex::new(None);

pub(crate) fn take() -> Option<SshProjectLink> {
    PENDING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
}

pub(crate) fn open(app: &AppHandle, urls: &[Url]) {
    let Some(link) = urls.iter().rev().find_map(|url| {
        parse(url)
            .inspect_err(|error| eprintln!("Lien Soreno ignoré : {error}"))
            .ok()
    }) else {
        return;
    };
    crate::desktop_attention::show_main_window(app);
    *PENDING.lock().unwrap_or_else(PoisonError::into_inner) = Some(link);
    let _ = app.emit("project-link-opened", ());
}

fn parse(url: &Url) -> Result<SshProjectLink, String> {
    if url.scheme() != "soreno" || url.host_str() != Some("open") || !matches!(url.path(), "" | "/")
    {
        return Err("seul soreno://open est pris en charge.".into());
    }
    let (mut host, mut user, mut port, mut path, mut name) = (None, None, None, None, None);
    for (key, value) in url.query_pairs() {
        let value = Some(value.into_owned()).filter(|value| !value.is_empty());
        match key.as_ref() {
            "host" => host = value,
            "user" => user = value,
            "port" => port = value,
            "path" => path = value,
            "name" => name = value,
            _ => {}
        }
    }
    let ssh = SshConnection {
        host: host.ok_or("hôte SSH manquant.")?,
        user,
        port: port
            .map(|port| port.parse().map_err(|_| "port SSH invalide."))
            .transpose()?,
        identity_file: None,
        host_key: None,
    };
    crate::ssh::validate(&ssh)?;
    let path = path.ok_or("dossier SSH manquant.")?;
    crate::ssh::validate_path(&path)?;
    let name = name.map(|name| name.trim().to_string());
    if name
        .as_ref()
        .is_some_and(|name| name.chars().count() > 200 || name.chars().any(char::is_control))
    {
        return Err("nom de projet invalide.".into());
    }
    Ok(SshProjectLink {
        ssh,
        path,
        name: name.filter(|name| !name.is_empty()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(url: &str) -> Result<SshProjectLink, String> {
        parse(&url.parse().unwrap())
    }

    #[test]
    fn parses_a_devbox_link() {
        assert_eq!(
            parsed("soreno://open?host=devbox.example&user=dev&port=2222&path=%2Fworkspace%2Fmain&name=Workspace%20produit"),
            Ok(SshProjectLink {
                ssh: SshConnection {
                    host: "devbox.example".into(),
                    user: Some("dev".into()),
                    port: Some(2222),
                    identity_file: None,
                    host_key: None,
                },
                path: "/workspace/main".into(),
                name: Some("Workspace produit".into()),
            })
        );
        assert!(
            parsed("soreno://open/?host=devbox&path=/srv").is_ok_and(|link| link.name.is_none())
        );
    }

    #[test]
    fn rejects_unsafe_or_incomplete_links() {
        for url in [
            "soreno://delete?host=devbox&path=/srv",
            "soreno://open?path=/srv",
            "soreno://open?host=-oProxyCommand=evil&path=/srv",
            "soreno://open?host=devbox&user=-oEvil&path=/srv",
            "soreno://open?host=devbox&port=70000&path=/srv",
            "soreno://open?host=devbox&path=relative",
            "soreno://open?host=devbox",
            "soreno://open?host=devbox&path=/srv&name=a%0Ab",
        ] {
            assert!(parsed(url).is_err(), "{url}");
        }
    }
}
