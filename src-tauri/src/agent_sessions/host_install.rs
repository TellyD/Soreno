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
pub(super) const INCOMPATIBLE: &str = "Serveur SSH incompatible avec soreno-host";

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
                "{INCOMPATIBLE} : {}.",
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
        .ok_or("Réponse soreno-host distante incomplète.")?;
    let path = String::from_utf8(path.to_vec())
        .map_err(|_| "Chemin soreno-host distant non UTF-8.".to_string())?;
    crate::ssh::validate_path(&path)?;
    if !path.ends_with(&target_suffix(hash)) {
        return Err("Chemin soreno-host distant inattendu.".into());
    }
    Ok(path)
}

// shortcut: removes the `soreno-remote` service of the withdrawn mobile access, silently and best
// effort, at each lookup; delete once servers had time to be cleaned.
// A service still stopping (`--no-block`, the lookup must not wait on systemd) or a standalone one
// that outlives ~6 s keeps its files, for a later lookup to retry.
// shortcut: Tailscale-era installs keep their tailnet-only `tailscale serve` on ports 8443/8444,
// remove them by hand if a server still has one.
// shortcut: ignores the `start.lock` of a Soreno 1.4.8 or older starting the standalone service at the
// same moment on the same server, which can orphan that process; lock first if this is ever seen.
// Only a regular unit running a Soreno binary is stopped, only a non-symlinked `remote` holding the
// service's identity or binary is deleted: anything else is left alone.
const REMOVE_MOBILE_SERVICE: &str = r#"(
root="$HOME/.cache/soreno"
base="$root/remote"
unit="$HOME/.config/systemd/user/soreno-remote.service"
[ -e "$base" ] || [ -e "$unit" ] || exit 0
if [ -f "$unit" ] && [ ! -L "$unit" ] && grep -q '^ExecStart=%h/\.cache/soreno/remote/[^/][^/]*/soreno-remote serve ' "$unit"; then
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now --no-block soreno-remote.service
    case "$(systemctl --user is-active soreno-remote.service)" in inactive|failed) ;; *) exit 0 ;; esac
  fi
  rm -f -- "$unit"
  systemctl --user daemon-reload || :
fi
[ ! -L "$root" ] && [ -d "$base" ] && [ ! -L "$base" ] || exit 0
set -- "$base"/*/soreno-remote
[ -f "$base/identity.json" ] || [ -f "$1" ] || exit 0
pid=
read -r pid < "$base/pid" || pid=
real=$(cd -- "$base" && pwd -P) || real=
runs() { [ -n "$real" ] && case "$(readlink "/proc/$pid/exe")" in "$real"/*/soreno-remote) ;; *) false ;; esac; }
case "$pid" in
  ''|*[!0-9]*) ;;
  *)
    # The service writes a last state.json on SIGTERM: deleting before it exits leaves it behind.
    if runs; then
      kill "$pid"
      tries=0
      while runs; do
        tries=$((tries + 1))
        [ "$tries" -ne 25 ] || kill -9 "$pid"
        [ "$tries" -le 30 ] || exit 0
        sleep 0.2
      done
    fi
    ;;
esac
rm -rf -- "$base"
) < /dev/null > /dev/null 2>&1 || :"#;

// Also refreshes `soreno-attach`, best effort: it must never block the lookup. Prints the state
// of the CLI named by `cli` (`cli_install::remote_check`), then that of `soreno-host`.
fn cache_script(hash: &str, cli: &str) -> String {
    let helper = crate::ssh::quote(ATTACH_HELPER.trim_end());
    let cli = cli_install::remote_check(cli);
    format!(
        r#"{REMOVE_MOBILE_SERVICE}
{HASH_FILE}
base="$HOME/.cache/soreno"
helper={helper}
(h="$base/bin" t="$base/bin/.soreno-attach.$$"
umask 077 && mkdir -p -- "$h" && [ ! -L "$base" ] && [ ! -L "$h" ] || exit
[ "$(cat -- "$h/soreno-attach" 2>/dev/null)" != "$helper" ] || exit
printf '%s\n' "$helper" > "$t" && chmod 700 "$t" && mv -f -- "$t" "$h/soreno-attach" || rm -f -- "$t") 2>/dev/null || :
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
        _ => return Err("Réponse inattendue lors de la recherche de soreno-host.".into()),
    };
    if !cli_current {
        crate::ssh::run(
            connection,
            &cli_install::remote_install_script(cli.hash),
            Some(cli.bytes),
            4096,
        )
        .map_err(|error| format!("Installation du CLI soreno impossible : {error}"))?;
    }
    if let Some(path) = cached.strip_prefix(b"f") {
        return parse_path(path, binary.hash);
    }
    if cached != b"m" {
        return Err("Réponse inattendue lors de la recherche de soreno-host.".into());
    }
    let installed = crate::ssh::run(
        connection,
        &install_script(binary.hash),
        Some(binary.bytes),
        4096,
    )
    .map_err(|error| format!("Installation de soreno-host impossible : {error}"))?;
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

    fn run(script: &str, home: &std::path::Path, input: Option<&[u8]>) -> Vec<u8> {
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
        let output = child.wait_with_output().unwrap();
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

    /// A lookup on a server whose `PATH` starts with `home/bin`, where tests put fake commands.
    #[cfg(target_os = "linux")]
    fn lookup(home: &std::path::Path) {
        let output = Command::new("/bin/sh")
            .args(["-c", &cache_script("0", "0")])
            .env_clear()
            .env("HOME", home)
            .env(
                "PATH",
                format!("{}:/usr/bin:/bin", home.join("bin").display()),
            )
            .output()
            .unwrap();
        assert_eq!(output.stdout, b"sm", "{output:?}");
    }

    /// A fake `systemctl` that logs its calls and reports `$HOME/state` for `is-active`.
    #[cfg(target_os = "linux")]
    fn fake_systemctl(home: &std::path::Path) -> std::path::PathBuf {
        let log = home.join("systemctl.log");
        let systemctl = home.join("bin/systemctl");
        std::fs::create_dir_all(systemctl.parent().unwrap()).unwrap();
        std::fs::write(
            &systemctl,
            format!(
                "#!/bin/sh\necho \"$*\" >> '{}'\ncase \"$*\" in *is-active*) cat \"$HOME/state\" ;; esac\n",
                log.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&systemctl, std::fs::Permissions::from_mode(0o755)).unwrap();
        log
    }

    /// Starts `script` as a standalone `soreno-remote` recorded in `$base/pid`.
    #[cfg(target_os = "linux")]
    fn standalone_service(base: &std::path::Path, script: &str) -> std::process::Child {
        let binary = base.join("0123abcd/soreno-remote");
        std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
        std::fs::copy("/bin/sh", &binary).unwrap();
        // A test thread forking while the copy was open keeps it busy until that child execs.
        let service = loop {
            match Command::new(&binary)
                .args(["-c", script])
                .stdin(Stdio::piped())
                .spawn()
            {
                Err(error) if error.kind() == std::io::ErrorKind::ExecutableFileBusy => {
                    std::thread::sleep(std::time::Duration::from_millis(10))
                }
                spawned => break spawned.unwrap(),
            }
        };
        std::fs::write(base.join("pid"), format!("{}\n", service.id())).unwrap();
        service
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn lookup_removes_the_withdrawn_mobile_service() {
        use std::os::unix::process::ExitStatusExt;
        let home = home("mobile");
        let log = fake_systemctl(&home);
        let unit = home.join(".config/systemd/user/soreno-remote.service");
        std::fs::create_dir_all(unit.parent().unwrap()).unwrap();
        std::fs::write(
            &unit,
            "[Service]\nExecStart=%h/.cache/soreno/remote/0123abcd/soreno-remote serve --listen 127.0.0.1:8765\n",
        )
        .unwrap();
        let base = home.join(".cache/soreno/remote");
        let mut service = standalone_service(&base, "read line");

        // A unit still stopping keeps every file, and the lookup still answers.
        std::fs::write(home.join("state"), "deactivating\n").unwrap();
        lookup(&home);
        let calls = std::fs::read_to_string(&log).unwrap();
        assert!(
            calls.contains("--user disable --now --no-block soreno-remote.service\n"),
            "{calls}"
        );
        assert!(unit.exists() && base.exists());

        std::fs::write(home.join("state"), "inactive\n").unwrap();
        lookup(&home);
        assert!(!unit.exists() && !base.exists());
        assert_eq!(service.wait().unwrap().signal(), Some(libc::SIGTERM));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn lookup_leaves_a_foreign_unit_behind_the_service_name_alone() {
        let home = home("foreign-unit");
        let log = fake_systemctl(&home);
        std::fs::write(home.join("state"), "inactive\n").unwrap();
        let units = home.join(".config/systemd/user");
        std::fs::create_dir_all(&units).unwrap();
        let target = units.join("backup.service");
        std::fs::write(&target, "[Service]\nExecStart=/usr/bin/backup\n").unwrap();
        let unit = units.join("soreno-remote.service");
        std::os::unix::fs::symlink(&target, &unit).unwrap();

        lookup(&home);
        let calls = std::fs::read_to_string(&log).unwrap_or_default();
        assert!(!calls.contains("disable"), "{calls}");
        assert!(unit.symlink_metadata().is_ok() && target.exists());
        std::fs::remove_dir_all(home).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn lookup_never_deletes_a_remote_directory_reached_through_a_symlink() {
        let root = home("foreign-dir");
        let home = root.join("home");
        let elsewhere = root.join("work");
        let file = elsewhere.join("remote/notes.txt");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "keep\n").unwrap();
        std::fs::create_dir_all(home.join(".cache")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, home.join(".cache/soreno")).unwrap();

        lookup(&home);
        assert!(file.exists());
        // Even a directory looking like the service's, when reached through the symlink.
        std::fs::write(elsewhere.join("remote/identity.json"), "{}\n").unwrap();
        lookup(&home);
        assert!(file.exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn lookup_waits_for_the_standalone_service_last_state_before_deleting() {
        let home = home("standalone");
        fake_systemctl(&home);
        let base = home.join(".cache/soreno/remote");
        // Like the real service, its SIGTERM handler writes state.json, recreating the directory.
        let mut service = standalone_service(
            &base,
            &format!(
                "trap 'sleep 0.3; mkdir -p {0}; echo {{}} > {0}/state.json; exit 0' TERM; while :; do sleep 0.1; done",
                base.display()
            ),
        );

        lookup(&home);
        assert!(service.wait().unwrap().success());
        assert!(!base.exists());
        std::fs::remove_dir_all(home).unwrap();
    }
}
