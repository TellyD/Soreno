use super::hex;
use sha2::{Digest, Sha256};
use std::{
    hash::{BuildHasher, RandomState},
    io::{self, Read, Write},
    path::Path,
    sync::OnceLock,
};

// shortcut: agents that run commands, designers included, can read this file and sign as another session; hide it from them (Codex `deny`) if designer confinement must hold.
const SECRET_FILE: &str = "cli-secret";
const SECRET_LENGTH: usize = 32;

type Secret = [u8; SECRET_LENGTH];

static SECRET: OnceLock<Secret> = OnceLock::new();

pub(super) fn session_token(session_id: &str) -> String {
    token_with(secret(), session_id)
}

/// The session a token was issued to, when it is genuine.
pub(super) fn verify(token: &str) -> Option<&str> {
    verify_with(secret(), token)
}

/// Keeps the secret of `directory`, created on first use so tokens outlive an app restart.
pub(super) fn load(directory: &Path) -> io::Result<()> {
    let path = directory.join(SECRET_FILE);
    let mut stored = Vec::new();
    match std::fs::File::open(&path) {
        Ok(mut file) => {
            file.read_to_end(&mut stored)?;
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let secret = match Secret::try_from(stored.as_slice()) {
        Ok(secret) => secret,
        Err(_) => {
            let secret = random_secret();
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create(true).truncate(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            options.open(&path)?.write_all(&secret)?;
            secret
        }
    };
    // A token issued before `start` keeps the process secret.
    let _ = SECRET.set(secret);
    Ok(())
}

fn secret() -> &'static Secret {
    SECRET.get_or_init(random_secret)
}

// std's hasher keys are the OS randomness reachable without a new dependency: 128 bits, enough for an HMAC key.
fn random_secret() -> Secret {
    let state = RandomState::new();
    let mut digest = Sha256::new();
    for index in 0..4u8 {
        digest.update(state.hash_one(index).to_le_bytes());
    }
    digest.update(std::process::id().to_le_bytes());
    digest.update(format!("{:?}", std::time::SystemTime::now()));
    digest.finalize().into()
}

fn token_with(secret: &Secret, session_id: &str) -> String {
    format!("{session_id}.{}", hex(&hmac(secret, session_id.as_bytes())))
}

fn verify_with<'a>(secret: &Secret, token: &'a str) -> Option<&'a str> {
    let (session_id, _) = token.rsplit_once('.')?;
    let expected = token_with(secret, session_id);
    let same = expected.len() == token.len()
        && expected
            .bytes()
            .zip(token.bytes())
            .fold(0, |difference, (left, right)| difference | (left ^ right))
            == 0;
    same.then_some(session_id)
}

fn hmac(key: &Secret, message: &[u8]) -> [u8; 32] {
    let mut inner_pad = [0x36u8; 64];
    let mut outer_pad = [0x5cu8; 64];
    for (index, byte) in key.iter().enumerate() {
        inner_pad[index] ^= byte;
        outer_pad[index] ^= byte;
    }
    let inner = Sha256::new()
        .chain_update(inner_pad)
        .chain_update(message)
        .finalize();
    Sha256::new()
        .chain_update(outer_pad)
        .chain_update(inner)
        .finalize()
        .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_matches_rfc_4231() {
        let mut key = [0u8; 32];
        key[..20].fill(0x0b);
        // RFC 4231 case 1 pads its 20-byte key with zeros to the block size, as `hmac` does.
        assert_eq!(
            hex(&hmac(&key, b"Hi There")),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
    }

    #[test]
    fn only_untampered_tokens_name_their_session() {
        let secret = [7u8; 32];
        let token = token_with(&secret, "session.a");
        assert_eq!(verify_with(&secret, &token), Some("session.a"));
        let other = token_with(&secret, "session-b");
        let (_, signature) = other.rsplit_once('.').unwrap();
        for forged in [
            format!("session.a.{signature}"),
            format!("{}0", &token[..token.len() - 1]),
            token[..token.len() - 2].to_owned(),
            "session.a".to_owned(),
        ] {
            assert_eq!(verify_with(&secret, &forged), None, "{forged}");
        }
        assert_eq!(verify_with(&[8u8; 32], &token), None);
    }
}
