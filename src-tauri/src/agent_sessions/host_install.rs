//! Installs the embedded `soreno-host` on an SSH server, under a path named by its SHA-256, and
//! the matching `soreno` CLI beside `soreno-attach`.
use super::{cli_install, Result};
use crate::ssh::SshConnection;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

const DETECT: &str = "set -eu; printf '%s\\0%s\\0' \"$(uname -s)\" \"$(uname -m)\"";
pub(super) const HASH_FILE: &str = r#"hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else return 1
  fi
}"#;
// A CRLF checkout would deploy `#!/bin/sh\r`, which the server cannot execute.
static ATTACH_HELPER: LazyLock<String> =
    LazyLock::new(|| unix_lines(include_str!("remote_attach.sh")));
pub(super) const ATTACH_HELPER_PATH: &str = ".cache/soreno/bin/soreno-attach";
/// Starts the error of a server no embedded `soreno-host` runs on.
pub(super) const INCOMPATIBLE: &str = "SSH server incompatible with soreno-host";

fn unix_lines(script: &str) -> String {
    script.replace("\r\n", "\n")
}

pub(super) struct Binary {
    pub(super) bytes: &'static [u8],
    pub(super) hash: &'static str,
}

pub(super) fn embedded(bytes: &'static [u8]) -> Binary {
    Binary {
        bytes,
        hash: format!("{:x}", Sha256::digest(bytes)).leak(),
    }
}

static LINUX_X86_64: LazyLock<Binary> =
    LazyLock::new(|| embedded(include_bytes!("../../host/bin/linux-x86_64/soreno-host")));
static LINUX_AARCH64: LazyLock<Binary> =
    LazyLock::new(|| embedded(include_bytes!("../../host/bin/linux-aarch64/soreno-host")));
static MACOS_X86_64: LazyLock<Binary> =
    LazyLock::new(|| embedded(include_bytes!("../../host/bin/macos-x86_64/soreno-host")));
static MACOS_ARM64: LazyLock<Binary> =
    LazyLock::new(|| embedded(include_bytes!("../../host/bin/macos-arm64/soreno-host")));

/// The server's `soreno-host` and `soreno` CLI.
fn binary(platform: &[u8]) -> Result<(&'static Binary, &'static Binary)> {
    match platform {
        b"Linux\0x86_64\0" => Ok((&LINUX_X86_64, &cli_install::LINUX_X86_64)),
        b"Linux\0aarch64\0" => Ok((&LINUX_AARCH64, &cli_install::LINUX_AARCH64)),
        b"Darwin\0x86_64\0" => Ok((&MACOS_X86_64, &cli_install::MACOS_X86_64)),
        b"Darwin\0arm64\0" => Ok((&MACOS_ARM64, &cli_install::MACOS_ARM64)),
        _ => {
            let label = String::from_utf8_lossy(platform).replace('\0', " / ");
            Err(format!(
                "{INCOMPATIBLE}: {}.",
                label.trim_end_matches(" / ")
            ))
        }
    }
}

fn target_suffix(hash: &str) -> String {
    format!("/.cache/soreno/host/{hash}/soreno-host")
}

/// The path each embedded `soreno-host` installs to, as shell words.
pub(super) fn embedded_paths() -> String {
    [
        &*LINUX_X86_64,
        &*LINUX_AARCH64,
        &*MACOS_X86_64,
        &*MACOS_ARM64,
    ]
    .map(|binary| format!("\"$HOME{}\"", target_suffix(binary.hash)))
    .join(" ")
}

/// The `soreno` CLI's directory on the server of `host`, a path `ensure` returned.
pub(super) fn cli_directory(host: &str) -> String {
    let base = host.rsplitn(4, '/').nth(3).unwrap_or_default();
    format!("{base}/bin")
}

fn parse_path(output: &[u8], hash: &str) -> Result<String> {
    let path = output
        .strip_suffix(&[0])
        .ok_or("Incomplete remote soreno-host response.")?;
    let path = String::from_utf8(path.to_vec())
        .map_err(|_| "Remote soreno-host path is not UTF-8.".to_string())?;
    crate::ssh::validate_path(&path)?;
    if !path.ends_with(&target_suffix(hash)) {
        return Err("Unexpected remote soreno-host path.".into());
    }
    Ok(path)
}

// Also refreshes `soreno-attach`, best effort: it must never block the lookup. Prints the state
// of the CLI named by `cli` (`cli_install::remote_check`), then that of `soreno-host`.
fn cache_script(hash: &str, cli: &str) -> String {
    let helper = crate::ssh::quote(ATTACH_HELPER.trim_end());
    let cli = cli_install::remote_check(cli);
    format!(
        r#"{HASH_FILE}
base="$HOME/.cache/soreno"
helper={helper}
(h="$base/bin" t="$base/bin/.soreno-attach.$$"
umask 077 && mkdir -p -- "$h" && [ ! -L "$base" ] && [ ! -L "$h" ] || exit
[ "$(cat -- "$h/soreno-attach" 2>/dev/null)" != "$helper" ] || exit
printf '%s\n' "$helper" > "$t" && chmod 700 "$t" && [ ! -d "$h/soreno-attach" ] && mv -f -- "$t" "$h/soreno-attach" || rm -f -- "$t") 2>/dev/null || :
{cli}
versions="$base/host"
dir="$versions/{hash}"
t="$dir/soreno-host"
if [ -d "$base" ] && [ ! -L "$base" ] && [ -d "$versions" ] && [ ! -L "$versions" ] && [ -d "$dir" ] && [ ! -L "$dir" ] && [ -f "$t" ] && [ ! -L "$t" ] && [ -x "$t" ] && [ "$(hash_file "$t" 2>/dev/null || :)" = {hash} ]; then
  printf 'f%s\0' "$t"
else
  printf m
fi"#
    )
}

// The new version removes the previous ones that no live session runs; the timers follow it first.
fn install_script(hash: &str) -> String {
    format!(
        r#"set -eu
{HASH_FILE}
umask 077
base="$HOME/.cache/soreno"
mkdir -p "$base"
[ -d "$base" ] && [ ! -L "$base" ] || exit 20
versions="$base/host"
mkdir -p "$versions"
[ -d "$versions" ] && [ ! -L "$versions" ] || exit 21
dir="$versions/{hash}"
mkdir -p "$dir"
[ -d "$dir" ] && [ ! -L "$dir" ] || exit 22
t="$dir/soreno-host"
tmp="$dir/.soreno-host.$$"
trap 'rm -f "$tmp"' EXIT HUP INT TERM
cat > "$tmp"
chmod 700 "$tmp"
[ "$(hash_file "$tmp")" = {hash} ] || exit 23
"$tmp" --version >/dev/null 2>&1 || exit 24
# `mv` would move the file inside a directory, even through a link.
[ ! -d "$t" ] || exit 25
mv -f "$tmp" "$t"
trap - EXIT HUP INT TERM
a="$HOME/.config/soreno/automations"
if [ -d "$a" ] && [ ! -L "$a" ] && [ -f "$a/host" ] && [ ! -L "$a/host" ]; then
  printf '%s\n' "$t" > "$a/host.tmp" && mv -f -- "$a/host.tmp" "$a/host"
fi && "$t" gc "$base" >/dev/null 2>&1 || :
printf '%s\0' "$t""#
    )
}

/// The remote path of `soreno-host`, installed when missing, as is the `soreno` CLI.
pub(super) fn ensure(connection: &SshConnection) -> Result<String> {
    let platform = crate::ssh::run(connection, DETECT, None, 128)?;
    let (binary, cli) = binary(&platform)?;
    let cached = crate::ssh::run(connection, &cache_script(binary.hash, cli.hash), None, 4096)?;
    let (cli_current, cached) = match cached.split_first() {
        Some((b'c', cached)) => (true, cached),
        Some((b's', cached)) => (false, cached),
        _ => return Err("Unexpected response while looking for soreno-host.".into()),
    };
    if !cli_current {
        crate::ssh::run(
            connection,
            &cli_install::remote_install_script(cli.hash),
            Some(cli.bytes),
            4096,
        )
        .map_err(|error| format!("Could not install the soreno CLI: {error}"))?;
    }
    if let Some(path) = cached.strip_prefix(b"f") {
        return parse_path(path, binary.hash);
    }
    if cached != b"m" {
        return Err("Unexpected response while looking for soreno-host.".into());
    }
    let installed = crate::ssh::run(
        connection,
        &install_script(binary.hash),
        Some(binary.bytes),
        4096,
    )
    .map_err(|error| format!("Could not install soreno-host: {error}"))?;
    parse_path(&installed, binary.hash)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{
        io::Write,
        os::unix::fs::PermissionsExt,
        process::{Command, Stdio},
        sync::atomic::{AtomicUsize, Ordering},
    };

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn home(name: &str) -> std::path::PathBuf {
        let home = std::env::temp_dir().join(format!(
            "soreno-{name}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&home).unwrap();
        home
    }

    fn output(script: &str, home: &std::path::Path, input: Option<&[u8]>) -> std::process::Output {
        let mut child = Command::new("sh")
            .args(["-c", script])
            .env("HOME", home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        if let Some(input) = input {
            child.stdin.take().unwrap().write_all(input).unwrap();
        }
        child.wait_with_output().unwrap()
    }

    fn run(script: &str, home: &std::path::Path, input: Option<&[u8]>) -> Vec<u8> {
        let output = output(script, home, input);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        output.stdout
    }

    fn native() -> (&'static Binary, &'static Binary) {
        binary(match (std::env::consts::OS, std::env::consts::ARCH) {
            ("linux", "x86_64") => b"Linux\0x86_64\0".as_slice(),
            ("linux", "aarch64") => b"Linux\0aarch64\0".as_slice(),
            ("macos", "x86_64") => b"Darwin\0x86_64\0".as_slice(),
            ("macos", "aarch64") => b"Darwin\0arm64\0".as_slice(),
            platform => panic!("unsupported test platform: {platform:?}"),
        })
        .unwrap()
    }

    #[test]
    fn every_supported_target_embeds_a_binary() {
        for platform in [
            b"Linux\0x86_64\0".as_slice(),
            b"Linux\0aarch64\0",
            b"Darwin\0x86_64\0",
            b"Darwin\0arm64\0",
        ] {
            let (host, cli) = binary(platform).unwrap();
            assert!(!host.bytes.is_empty() && !cli.bytes.is_empty());
        }
        assert!(binary(b"FreeBSD\0x86_64\0").is_err());
        assert!(binary(b"Linux\0x86_64\0extra").is_err());
    }

    #[test]
    fn installation_is_atomic_private_reused_and_drops_unused_versions() {
        let home = home("host-install");
        let (binary, cli) = native();
        let stale = home.join(".cache/soreno/host").join("0".repeat(64));
        std::fs::create_dir_all(&stale).unwrap();
        std::fs::write(stale.join("soreno-host"), b"ancien").unwrap();
        let timers = home.join(".config/soreno/automations/host");
        std::fs::create_dir_all(timers.parent().unwrap()).unwrap();
        std::fs::write(
            &timers,
            format!("{}\n", stale.join("soreno-host").display()),
        )
        .unwrap();
        let installed = run(&install_script(binary.hash), &home, Some(binary.bytes));
        let path = parse_path(&installed, binary.hash).unwrap();
        assert_eq!(
            std::fs::read_to_string(&timers).unwrap(),
            format!("{path}\n")
        );
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert!(!stale.exists());
        let cached = run(&cache_script(binary.hash, cli.hash), &home, None);
        assert_eq!(parse_path(&cached[2..], binary.hash).unwrap(), path);
        std::fs::write(&path, b"corrompu").unwrap();
        assert_eq!(
            run(&cache_script(binary.hash, cli.hash), &home, None),
            b"sm"
        );
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn installation_never_publishes_into_a_linked_directory() {
        let home = home("host-install-link");
        let (binary, _) = native();
        let elsewhere = home.join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        let dir = home.join(".cache/soreno/host").join(binary.hash);
        std::fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(&elsewhere, dir.join("soreno-host")).unwrap();
        let installed = output(&install_script(binary.hash), &home, Some(binary.bytes));
        assert_eq!(installed.status.code(), Some(25), "{installed:?}");
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn the_cli_is_installed_privately_where_launches_put_it_on_path() {
        let home = home("cli-install");
        let (_, cli) = native();
        assert_eq!(run(&cache_script("0", cli.hash), &home, None), b"sm");
        run(
            &cli_install::remote_install_script(cli.hash),
            &home,
            Some(cli.bytes),
        );
        let host = format!(
            "{}/.cache/soreno/host/{}/soreno-host",
            home.display(),
            "0".repeat(64)
        );
        let installed = std::path::Path::new(&cli_directory(&host)).join("soreno");
        assert_eq!(installed, home.join(".cache/soreno/bin/soreno"));
        assert_eq!(std::fs::read(&installed).unwrap(), cli.bytes);
        assert_eq!(
            std::fs::metadata(&installed).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(run(&cache_script("0", cli.hash), &home, None), b"cm");
        std::fs::write(&installed, b"ancien").unwrap();
        assert_eq!(run(&cache_script("0", cli.hash), &home, None), b"sm");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn lookup_keeps_a_private_current_attach_helper_outside_links() {
        let home = home("attach-helper");
        let helper = home.join(ATTACH_HELPER_PATH);
        assert_eq!(run(&cache_script("0", "0"), &home, None), b"sm");
        assert_eq!(std::fs::read_to_string(&helper).unwrap(), *ATTACH_HELPER);
        assert_eq!(
            std::fs::metadata(&helper).unwrap().permissions().mode() & 0o777,
            0o700
        );

        std::fs::write(&helper, "ancien").unwrap();
        assert_eq!(run(&cache_script("0", "0"), &home, None), b"sm");
        assert_eq!(std::fs::read_to_string(&helper).unwrap(), *ATTACH_HELPER);

        let bin = helper.parent().unwrap();
        let elsewhere = home.join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        std::fs::remove_dir_all(bin).unwrap();
        std::os::unix::fs::symlink(&elsewhere, bin).unwrap();
        assert_eq!(run(&cache_script("0", "0"), &home, None), b"sm");
        assert!(!elsewhere.join("soreno-attach").exists());

        std::fs::remove_file(bin).unwrap();
        std::fs::create_dir(bin).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &helper).unwrap();
        assert_eq!(run(&cache_script("0", "0"), &home, None), b"sm");
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn crlf_scripts_are_deployed_with_unix_line_endings() {
        assert_eq!(
            unix_lines("#!/bin/sh\r\nprintf 'a\\r'\r\nexit 0\r\n"),
            "#!/bin/sh\nprintf 'a\\r'\nexit 0\n"
        );
        assert!(!ATTACH_HELPER.contains('\r'));
    }
}
