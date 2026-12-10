//! Installs the `soreno` CLI agents call, and gives their launches its environment.
use super::{
    host_install::{self, embedded, Binary, HASH_FILE},
    AgentProject, Result,
};
use std::{
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

pub(super) static LINUX_X86_64: LazyLock<Binary> =
    LazyLock::new(|| embedded(include_bytes!("../../host/bin/linux-x86_64/soreno")));
pub(super) static LINUX_AARCH64: LazyLock<Binary> =
    LazyLock::new(|| embedded(include_bytes!("../../host/bin/linux-aarch64/soreno")));
pub(super) static MACOS_X86_64: LazyLock<Binary> =
    LazyLock::new(|| embedded(include_bytes!("../../host/bin/macos-x86_64/soreno")));
pub(super) static MACOS_ARM64: LazyLock<Binary> =
    LazyLock::new(|| embedded(include_bytes!("../../host/bin/macos-arm64/soreno")));
#[cfg(windows)]
static WINDOWS_X86_64: LazyLock<Binary> =
    LazyLock::new(|| embedded(include_bytes!("../../host/bin/windows-x86_64/soreno.exe")));

#[cfg(windows)]
const FILE_NAME: &str = "soreno.exe";
#[cfg(unix)]
const FILE_NAME: &str = "soreno";

fn local_binary() -> &'static Binary {
    #[cfg(windows)]
    return &WINDOWS_X86_64;
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    return &LINUX_X86_64;
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    return &LINUX_AARCH64;
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    return &MACOS_X86_64;
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    return &MACOS_ARM64;
}

/// Prints `c` when `$HOME/.cache/soreno/bin/soreno` is the CLI named by `hash`, else `s`.
pub(super) fn remote_check(hash: &str) -> String {
    format!(
        r#"c="$HOME/.cache/soreno/bin/soreno"
if [ ! -L "$HOME/.cache/soreno" ] && [ ! -L "$HOME/.cache/soreno/bin" ] && [ -f "$c" ] && [ ! -L "$c" ] && [ -x "$c" ] && [ "$(hash_file "$c" 2>/dev/null || :)" = {hash} ]; then
  printf c
else
  printf s
fi"#
    )
}

// shortcut: one CLI copy per account, local or SSH, so two Soreno versions running at once share the last one installed and a protocol change breaks the other's commands; install per version if users run several versions side by side.
/// Installs the CLI read on stdin as `$HOME/.cache/soreno/bin/soreno`, beside `soreno-attach`.
pub(super) fn remote_install_script(hash: &str) -> String {
    format!(
        r#"set -eu
{HASH_FILE}
umask 077
base="$HOME/.cache/soreno"
h="$base/bin"
mkdir -p "$h"
[ ! -L "$base" ] && [ -d "$h" ] && [ ! -L "$h" ] || exit 20
t="$h/.soreno.$$"
trap 'rm -f "$t"' EXIT HUP INT TERM
cat > "$t"
chmod 700 "$t"
[ "$(hash_file "$t")" = {hash} ] || exit 23
mv -f "$t" "$h/soreno"
trap - EXIT HUP INT TERM"#
    )
}

fn local_directory() -> Result<PathBuf> {
    // Tests leave the user's own installation alone; one shared copy, replaced atomically.
    #[cfg(test)]
    let root = Some(std::env::temp_dir().join("soreno-cli-test"));
    #[cfg(all(windows, not(test)))]
    let root = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(all(unix, not(test)))]
    let root = std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache"));
    Ok(root
        .ok_or("Dossier de cache introuvable pour le CLI soreno.")?
        .join("soreno")
        .join("bin"))
}

/// Replaces `directory/soreno` unless it already is `binary`.
fn install(directory: &Path, binary: &Binary) -> std::io::Result<()> {
    use sha2::{Digest, Sha256};
    let path = directory.join(FILE_NAME);
    if std::fs::read(&path).is_ok_and(|bytes| format!("{:x}", Sha256::digest(bytes)) == binary.hash)
    {
        return Ok(());
    }
    std::fs::create_dir_all(directory)?;
    let temporary = directory.join(format!(".{FILE_NAME}.{}", std::process::id()));
    let written = std::fs::write(&temporary, binary.bytes).and_then(|()| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&temporary, std::fs::Permissions::from_mode(0o755))?;
        }
        std::fs::rename(&temporary, &path)
    });
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written
}

static LOCAL: Mutex<Option<PathBuf>> = Mutex::new(None);

/// The directory of the app's own `soreno`, installed once per process.
fn local_bin_dir() -> Result<PathBuf> {
    let mut installed = LOCAL
        .lock()
        .map_err(|_| "Installation du CLI soreno verrouillée.")?;
    if let Some(directory) = &*installed {
        return Ok(directory.clone());
    }
    let directory = local_directory()?;
    install(&directory, local_binary())
        .map_err(|error| format!("Installation du CLI soreno impossible : {error}"))?;
    *installed = Some(directory.clone());
    Ok(directory)
}

/// `SORENO_BIN` and `SORENO_RELAY` (`relay` seen from Linux) of a distribution, installed once
/// per process.
#[cfg(windows)]
fn wsl(distribution: &str, relay: &Path) -> Result<(String, String)> {
    use super::environment::{probe_output, probe_output_with_input};
    use std::collections::HashMap;
    static INSTALLED: LazyLock<Mutex<HashMap<String, (String, String)>>> =
        LazyLock::new(Default::default);
    let mut installed = INSTALLED
        .lock()
        .map_err(|_| "Installation du CLI soreno verrouillée.")?;
    if let Some(found) = installed.get(distribution) {
        return Ok(found.clone());
    }
    let relay = relay.to_str().ok_or("Chemin du CLI soreno non Unicode.")?;
    let detect = format!(
        r#"set -eu
{HASH_FILE}
printf '%s\0%s\0%s\0%s' "$(uname -m)" "$HOME/.cache/soreno/bin" "$(wslpath -u "$1")" "$(hash_file "$HOME/.cache/soreno/bin/soreno" 2>/dev/null || :)""#
    );
    let mut probe = crate::subscription_usage::wsl_command(distribution, &detect);
    probe.args(["soreno", relay]);
    let output = probe_output(probe)?;
    let fields: Vec<&[u8]> = output.split(|byte| *byte == 0).collect();
    let [machine, bin, relay, installed_hash] = fields[..] else {
        return Err("Réponse WSL inattendue lors de l’installation du CLI soreno.".into());
    };
    let binary: &Binary = match machine {
        b"x86_64" => &LINUX_X86_64,
        b"aarch64" => &LINUX_AARCH64,
        _ => {
            return Err(format!(
                "Distribution WSL incompatible avec le CLI soreno : {}.",
                String::from_utf8_lossy(machine)
            ))
        }
    };
    if installed_hash != binary.hash.as_bytes() {
        let command = crate::subscription_usage::wsl_command(
            distribution,
            &remote_install_script(binary.hash),
        );
        probe_output_with_input(command, binary.bytes)
            .map_err(|error| format!("Installation du CLI soreno impossible : {error}"))?;
    }
    let text = |bytes: &[u8]| {
        String::from_utf8(bytes.to_vec())
            .map_err(|_| "Chemin WSL non UTF-8 pour le CLI soreno.".to_string())
    };
    let found = (text(bin)?, text(relay)?);
    installed.insert(distribution.to_owned(), found.clone());
    Ok(found)
}

/// What an agent launch in `project` needs to call `soreno`; `host`: the SSH server's
/// `soreno-host`, beside which `host_install::ensure` put the CLI.
pub(super) fn environment(
    project: &AgentProject,
    session_id: &str,
    host: Option<&str>,
) -> Result<Vec<(String, String)>> {
    let mut environment = vec![(
        "SORENO_SESSION_TOKEN".to_owned(),
        crate::cli_bridge::session_token(session_id),
    )];
    // The session's soreno-host master gives its program `SORENO_SOCKET`.
    if project.environment.kind == "ssh" {
        environment
            .extend(host.map(|host| ("SORENO_BIN".into(), host_install::cli_directory(host))));
        return Ok(environment);
    }
    environment
        .extend(crate::cli_bridge::socket_address().map(|socket| ("SORENO_SOCKET".into(), socket)));
    let directory = local_bin_dir()?;
    #[cfg(windows)]
    if project.environment.kind == "wsl" {
        let distribution = project
            .environment
            .distribution
            .as_deref()
            .ok_or("Choisissez une distribution WSL.")?;
        let (bin, relay) = wsl(distribution, &directory.join(FILE_NAME))?;
        environment.extend([("SORENO_BIN".into(), bin), ("SORENO_RELAY".into(), relay)]);
        return Ok(environment);
    }
    let directory = directory
        .into_os_string()
        .into_string()
        .map_err(|_| "Chemin du CLI soreno non Unicode.".to_string())?;
    #[cfg(windows)]
    environment.push((
        "PATH".into(),
        match std::env::var("PATH") {
            Ok(path) if !path.is_empty() => format!("{directory};{path}"),
            _ => directory,
        },
    ));
    #[cfg(unix)]
    environment.push(("SORENO_BIN".into(), directory));
    Ok(environment)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn local_install_replaces_only_a_different_cli() {
        let directory =
            crate::agent_sessions::tests::unique_temp_path("soreno-cli-install").join("bin");
        let binary = local_binary();
        let path = directory.join(FILE_NAME);
        install(&directory, binary).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), binary.bytes);
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o755
        );
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        install(&directory, binary).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().modified().unwrap(),
            modified
        );
        std::fs::write(&path, b"ancien").unwrap();
        install(&directory, binary).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), binary.bytes);
        std::fs::remove_dir_all(directory.parent().unwrap()).unwrap();
    }
}
