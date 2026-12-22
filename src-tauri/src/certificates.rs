//! Gives the sidecar the certificates that macOS trusts, for example the CA of a company.

use std::io::Write;
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

const FILE_NAME: &str = "trusted-certificates.der";

/// The app also works without this file. Then the sidecar trusts only the certificates of Java.
pub async fn export(dir: PathBuf) -> Option<PathBuf> {
    let written = tokio::task::spawn_blocking(move || {
        let found = rustls_native_certs::load_native_certs();
        for e in &found.errors {
            log::warn!("cannot read a trusted certificate: {e}");
        }
        write(&dir, &found.certs)
    })
    .await;
    match written.map_err(|e| e.to_string()).and_then(|r| r.map_err(|e| e.to_string())) {
        Ok(path) => Some(path),
        Err(e) => {
            log::warn!("cannot give the trusted certificates to the sidecar: {e}");
            None
        }
    }
}

fn write<C: AsRef<[u8]>>(dir: &Path, certificates: &[C]) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let mut file = NamedTempFile::new_in(dir)?;
    for certificate in certificates {
        file.write_all(certificate.as_ref())?;
    }
    let path = dir.join(FILE_NAME);
    file.persist(&path)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_file_has_the_certificates_of_macos_and_replaces_the_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("cache");
        write(&cache, &[b"old"]).unwrap();
        let path = export(cache.clone()).await.unwrap();
        // Each certificate in DER form starts with a sequence tag.
        assert_eq!(std::fs::read(&path).unwrap()[0], 0x30);
        assert_eq!(std::fs::read_dir(&cache).unwrap().count(), 1);
    }
}
