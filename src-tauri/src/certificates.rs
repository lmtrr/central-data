//! Gives the sidecar the certificates that the user or an administrator of this Mac trusts,
//! for example the CA of a company. Java already has the public certificates.

use core_foundation::array::{CFArray, CFArrayRef};
use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use security_framework::certificate::SecCertificate;
use security_framework::trust_settings::{Domain, TrustSettings};
use security_framework_sys::base::errSecSuccess;
use security_framework_sys::trust_settings::{
    kSecTrustSettingsDomainAdmin, kSecTrustSettingsDomainUser, kSecTrustSettingsResultDeny,
    kSecTrustSettingsResultTrustAsRoot, kSecTrustSettingsResultTrustRoot,
    SecTrustSettingsCopyTrustSettings, SecTrustSettingsDomain,
};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

const FILE_NAME: &str = "trusted-certificates.der";

const TLS_SERVER_POLICY: &str = "sslServer";
const POLICY: &str = "kSecTrustSettingsPolicy";
const POLICY_NAME: &str = "kSecTrustSettingsPolicyName";
const RESULT: &str = "kSecTrustSettingsResult";
// The sidecar cannot apply these limits: one host name, one app, or one use of the key.
const LIMITS: [&str; 3] = [
    "kSecTrustSettingsPolicyString",
    "kSecTrustSettingsApplication",
    "kSecTrustSettingsKeyUsage",
];

type Setting = CFDictionary<CFString, CFType>;

/// The app also works without this file. Then the sidecar trusts only the certificates of Java.
pub async fn export(dir: PathBuf) -> Option<PathBuf> {
    let written = tokio::task::spawn_blocking(move || {
        let certificates = added_certificates();
        if certificates.is_empty() {
            return Ok(None);
        }
        write(&dir, &certificates).map(Some)
    })
    .await;
    match written.map_err(|e| e.to_string()).and_then(|r| r.map_err(|e| e.to_string())) {
        Ok(path) => path,
        Err(e) => {
            log::warn!("cannot give the trusted certificates to the sidecar: {e}");
            None
        }
    }
}

// The settings of the user replace the settings of the administrator for the same certificate.
fn added_certificates() -> Vec<Vec<u8>> {
    let domains = [
        (Domain::User, kSecTrustSettingsDomainUser),
        (Domain::Admin, kSecTrustSettingsDomainAdmin),
    ];
    let mut trusted: HashMap<Vec<u8>, bool> = HashMap::new();
    for (domain, id) in domains {
        let certificates = match TrustSettings::new(domain).iter() {
            Ok(certificates) => certificates,
            Err(e) => {
                log::warn!("cannot read the trust settings of macOS: {e}");
                continue;
            }
        };
        for certificate in certificates {
            trusted
                .entry(certificate.to_der())
                .or_insert_with(|| settings_of(&certificate, id).is_some_and(|s| trusts_tls_servers(&s)));
        }
    }
    trusted.into_iter().filter_map(|(der, trusted)| trusted.then_some(der)).collect()
}

fn settings_of(certificate: &SecCertificate, domain: SecTrustSettingsDomain) -> Option<CFArray<Setting>> {
    let mut settings: CFArrayRef = std::ptr::null();
    // SAFETY: The certificate is valid during the call, and the caller owns the array of a "Copy" function.
    unsafe {
        let status = SecTrustSettingsCopyTrustSettings(certificate.as_CFTypeRef() as *mut _, domain, &mut settings);
        (status == errSecSuccess && !settings.is_null()).then(|| CFArray::wrap_under_create_rule(settings))
    }
}

fn number(setting: &Setting, key: &'static str) -> Option<i64> {
    setting.find(CFString::from_static_string(key))?.downcast::<CFNumber>()?.to_i64()
}

fn is_for_tls_servers(setting: &Setting) -> bool {
    match setting.find(CFString::from_static_string(POLICY_NAME)) {
        Some(name) => name.downcast::<CFString>().is_some_and(|name| name == TLS_SERVER_POLICY),
        // A setting without a policy is for all policies.
        None => !setting.contains_key(&CFString::from_static_string(POLICY)),
    }
}

fn is_limited(setting: &Setting) -> bool {
    LIMITS.iter().any(|key| setting.contains_key(&CFString::from_static_string(key)))
}

/// Each doubt means no trust. An empty list means "always trust" in macOS, but a list with settings
/// for other policies only, for example code signing, gives no trust for TLS.
fn trusts_tls_servers(settings: &CFArray<Setting>) -> bool {
    if settings.is_empty() {
        return true;
    }
    let mut trusted = false;
    for setting in settings.iter().filter(|s| is_for_tls_servers(s)) {
        // A setting without a result means "trust as a root".
        let result = number(&setting, RESULT).unwrap_or(i64::from(kSecTrustSettingsResultTrustRoot));
        if result == i64::from(kSecTrustSettingsResultDeny) {
            return false;
        }
        let trusts = result == i64::from(kSecTrustSettingsResultTrustRoot)
            || result == i64::from(kSecTrustSettingsResultTrustAsRoot);
        trusted |= trusts && !is_limited(&setting);
    }
    trusted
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

    fn text(key: &'static str, value: &str) -> (CFString, CFType) {
        (CFString::from_static_string(key), CFString::new(value).into_CFType())
    }

    fn result(value: u32) -> (CFString, CFType) {
        (CFString::from_static_string(RESULT), CFNumber::from(i64::from(value)).into_CFType())
    }

    fn trusts(settings: &[Vec<(CFString, CFType)>]) -> bool {
        let settings: Vec<Setting> = settings.iter().map(|s| CFDictionary::from_CFType_pairs(s)).collect();
        trusts_tls_servers(&CFArray::from_CFTypes(&settings))
    }

    #[test]
    fn a_certificate_that_is_trusted_for_tls_or_for_all_uses_is_exported() {
        let root = || result(kSecTrustSettingsResultTrustRoot);
        assert!(trusts(&[]));
        assert!(trusts(&[vec![]]));
        assert!(trusts(&[vec![root()]]));
        assert!(trusts(&[vec![text(POLICY_NAME, "CodeSigning"), root()], vec![text(POLICY_NAME, "sslServer"), root()]]));
    }

    #[test]
    fn a_certificate_without_full_trust_for_tls_is_not_exported() {
        let root = || result(kSecTrustSettingsResultTrustRoot);
        let deny = || result(kSecTrustSettingsResultDeny);
        assert!(!trusts(&[vec![text(POLICY_NAME, "CodeSigning"), root()]]), "signing only");
        assert!(!trusts(&[vec![text(POLICY, "a policy without a name"), root()]]), "unknown policy");
        for limit in LIMITS {
            assert!(!trusts(&[vec![text(POLICY_NAME, "sslServer"), text(limit, "x"), root()]]), "{limit}");
        }
        assert!(!trusts(&[vec![root()], vec![text(POLICY_NAME, "sslServer"), deny()]]), "denied");
    }

    #[test]
    fn the_file_has_all_certificates_and_replaces_the_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("cache");
        write(&cache, &[b"old file"]).unwrap();
        let path = write(&cache, &[b"one", b"two"]).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), b"onetwo");
        assert_eq!(std::fs::read_dir(&cache).unwrap().count(), 1);
    }
}
