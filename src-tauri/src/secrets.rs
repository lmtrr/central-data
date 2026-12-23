use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

pub const VAULT_ACCOUNT: &str = "secrets";

// Views send requests in the background. Each one must not show the macOS prompt again
// after the user refused it.
const REFUSAL_COOL_DOWN: Duration = Duration::from_secs(60);

pub trait SecretStore: Send {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

pub struct Keychain {
    pub service: &'static str,
}

impl Keychain {
    fn entry(&self, account: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(self.service, account).map_err(|e| e.to_string())
    }
}

impl SecretStore for Keychain {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        match self.entry(account)?.get_password() {
            Ok(password) => Ok(Some(password)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        self.entry(account)?
            .set_password(value)
            .map_err(|e| e.to_string())
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

struct Refusal {
    at: Instant,
    message: String,
}

// The account name comes from a connection ID. The item with all passwords is not an account.
fn check_account(account: &str) -> Result<(), String> {
    if account == VAULT_ACCOUNT {
        return Err("This connection has an ID that is not valid.".to_string());
    }
    Ok(())
}

type Lookup = Result<Option<String>, String>;

// macOS asks for permission one time for each keychain item. All passwords are in one item,
// so that the user gets one prompt.
pub struct Vault<S> {
    store: S,
    entries: Option<HashMap<String, String>>,
    missing: HashSet<String>,
    refusal: Option<Refusal>,
    cool_down: Duration,
}

impl<S: SecretStore> Vault<S> {
    pub fn new(store: S) -> Self {
        Self {
            store,
            entries: None,
            missing: HashSet::new(),
            refusal: None,
            cool_down: REFUSAL_COOL_DOWN,
        }
    }

    // The answer, if it is known without a keychain read. A refused read is an answer
    // until the cool-down ends.
    pub fn cached(&self, account: &str) -> Option<Lookup> {
        if let Some(password) = self.entries.as_ref().and_then(|map| map.get(account)) {
            return Some(Ok(Some(password.clone())));
        }
        if self.missing.contains(account) {
            return Some(Ok(None));
        }
        self.refusal
            .as_ref()
            .filter(|refusal| refusal.at.elapsed() < self.cool_down)
            .map(|refusal| Err(refusal.message.clone()))
    }

    pub fn password(&mut self, account: &str) -> Lookup {
        check_account(account)?;
        if let Some(known) = self.cached(account) {
            return known;
        }
        self.load()?;
        if let Some(known) = self.cached(account) {
            return known;
        }
        self.adopt_legacy_item(account)
    }

    // For an action of the user that asks for a password.
    pub fn end_cool_down(&mut self) {
        self.refusal = None;
    }

    fn refuse(&mut self, reason: &str) -> String {
        let message = format!(
            "Central Data cannot read the password from the keychain ({reason}). \
             Wait {} seconds, try again, and allow access in the macOS prompt.",
            self.cool_down.as_secs()
        );
        self.refusal = Some(Refusal {
            at: Instant::now(),
            message: message.clone(),
        });
        message
    }

    pub fn set(&mut self, account: &str, password: &str) -> Result<(), String> {
        self.set_all(HashMap::from([(account.to_string(), password.to_string())]))
    }

    /// Saves all passwords or none, because one item holds them.
    pub fn set_all(&mut self, passwords: HashMap<String, String>) -> Result<(), String> {
        passwords.keys().try_for_each(|account| check_account(account))?;
        let accounts: Vec<String> = passwords.keys().cloned().collect();
        let entries = self.loaded()?;
        let previous = entries.clone();
        entries.extend(passwords);
        if let Err(e) = self.save() {
            self.entries = Some(previous);
            return Err(e);
        }
        for account in &accounts {
            self.missing.remove(account);
            let _ = self.store.delete(account);
        }
        Ok(())
    }

    pub fn delete(&mut self, account: &str) -> Result<(), String> {
        check_account(account)?;
        let previous = self.loaded()?.remove(account);
        if previous.is_some() {
            if let Err(e) = self.save() {
                self.restore(account, previous);
                return Err(e);
            }
        }
        self.store.delete(account)?;
        self.missing.insert(account.to_string());
        Ok(())
    }

    pub fn copy(&mut self, from: &str, to: &str) -> Result<(), String> {
        match self.password(from)? {
            Some(password) => self.set(to, &password),
            None => Ok(()),
        }
    }

    fn load(&mut self) -> Result<(), String> {
        if self.entries.is_some() {
            return Ok(());
        }
        let stored = self.store.get(VAULT_ACCOUNT).and_then(|json| match json {
            // The error of the parser can contain a part of the passwords.
            Some(json) => serde_json::from_str(&json)
                .map_err(|_| "the stored passwords are not readable".to_string()),
            None => Ok(HashMap::new()),
        });
        self.entries = Some(stored.map_err(|e| self.refuse(&e))?);
        self.refusal = None;
        Ok(())
    }

    fn loaded(&mut self) -> Result<&mut HashMap<String, String>, String> {
        self.load()?;
        self.entries
            .as_mut()
            .ok_or_else(|| "the keychain is not available".to_string())
    }

    fn save(&mut self) -> Result<(), String> {
        let json = serde_json::to_string(self.loaded()?).map_err(|e| e.to_string())?;
        self.store.set(VAULT_ACCOUNT, &json)
    }

    fn restore(&mut self, account: &str, previous: Option<String>) {
        let Some(map) = &mut self.entries else {
            return;
        };
        match previous {
            Some(password) => map.insert(account.to_string(), password),
            None => map.remove(account),
        };
    }

    // Older versions kept one keychain item for each account.
    fn adopt_legacy_item(&mut self, account: &str) -> Lookup {
        let legacy = self.store.get(account).map_err(|e| self.refuse(&e))?;
        let Some(password) = legacy else {
            self.missing.insert(account.to_string());
            return Ok(None);
        };
        self.loaded()?.insert(account.to_string(), password.clone());
        if self.save().is_ok() {
            let _ = self.store.delete(account);
        }
        Ok(Some(password))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct FakeStore {
        items: Arc<Mutex<HashMap<String, String>>>,
        reads: Arc<Mutex<Vec<String>>>,
        denied: Arc<Mutex<Option<&'static str>>>,
    }

    impl FakeStore {
        fn with(items: &[(&str, &str)]) -> Self {
            let store = Self::default();
            for (account, value) in items {
                store
                    .items
                    .lock()
                    .unwrap()
                    .insert(account.to_string(), value.to_string());
            }
            store
        }

        fn item(&self, account: &str) -> Option<String> {
            self.items.lock().unwrap().get(account).cloned()
        }

        fn reads(&self) -> Vec<String> {
            self.reads.lock().unwrap().clone()
        }
    }

    impl SecretStore for FakeStore {
        fn get(&self, account: &str) -> Result<Option<String>, String> {
            self.reads.lock().unwrap().push(account.to_string());
            if *self.denied.lock().unwrap() == Some(account) {
                return Err("User canceled the operation".to_string());
            }
            Ok(self.item(account))
        }

        fn set(&self, account: &str, value: &str) -> Result<(), String> {
            self.items
                .lock()
                .unwrap()
                .insert(account.to_string(), value.to_string());
            Ok(())
        }

        fn delete(&self, account: &str) -> Result<(), String> {
            self.items.lock().unwrap().remove(account);
            Ok(())
        }
    }

    #[test]
    fn passwords_of_two_connections_need_one_keychain_item() {
        let store = FakeStore::default();
        let mut vault = Vault::new(store.clone());
        vault.set("spark", "pw-spark").unwrap();
        vault.set("zeppelin", "pw-zeppelin").unwrap();

        let mut next_start = Vault::new(store.clone());
        store.reads.lock().unwrap().clear();
        assert_eq!(next_start.password("spark"), Ok(Some("pw-spark".to_string())));
        assert_eq!(next_start.password("zeppelin"), Ok(Some("pw-zeppelin".to_string())));
        let read_items: Vec<String> = store
            .reads()
            .into_iter()
            .filter(|account| store.item(account).is_some())
            .collect();
        assert_eq!(read_items, vec![VAULT_ACCOUNT]);
    }

    #[test]
    fn a_refused_save_of_two_passwords_changes_none_of_them() {
        struct ReadOnly(FakeStore);
        impl SecretStore for ReadOnly {
            fn get(&self, account: &str) -> Result<Option<String>, String> {
                self.0.get(account)
            }
            fn set(&self, _account: &str, _value: &str) -> Result<(), String> {
                Err("locked".to_string())
            }
            fn delete(&self, account: &str) -> Result<(), String> {
                self.0.delete(account)
            }
        }
        let mut vault = Vault::new(ReadOnly(FakeStore::with(&[(VAULT_ACCOUNT, r#"{"c1":"old"}"#)])));
        let new = ["c1", "c1:zeppelin"].map(|account| (account.to_string(), "new".to_string()));
        assert!(vault.set_all(HashMap::from(new)).is_err());
        assert_eq!(vault.password("c1"), Ok(Some("old".to_string())));
        assert_eq!(vault.password("c1:zeppelin"), Ok(None));
    }

    #[test]
    fn no_connection_can_read_or_change_the_item_with_all_passwords() {
        let all = r#"{"c1":"pw"}"#;
        let store = FakeStore::with(&[(VAULT_ACCOUNT, all)]);
        let mut vault = Vault::new(store.clone());
        assert!(vault.password(VAULT_ACCOUNT).is_err());
        assert!(vault.copy(VAULT_ACCOUNT, "c2").is_err());
        assert!(vault.set(VAULT_ACCOUNT, "x").is_err());
        assert!(vault.delete(VAULT_ACCOUNT).is_err());
        assert_eq!(store.item(VAULT_ACCOUNT).as_deref(), Some(all));
    }

    #[test]
    fn a_password_from_an_older_version_moves_into_the_one_item() {
        let store = FakeStore::with(&[("spark", "legacy-pw")]);
        let mut vault = Vault::new(store.clone());
        assert_eq!(vault.password("spark"), Ok(Some("legacy-pw".to_string())));
        assert_eq!(store.item("spark"), None);

        let mut next_start = Vault::new(store.clone());
        store.reads.lock().unwrap().clear();
        assert_eq!(next_start.password("spark"), Ok(Some("legacy-pw".to_string())));
        assert_eq!(store.reads(), vec![VAULT_ACCOUNT]);
    }

    #[test]
    fn an_account_without_a_password_is_looked_up_one_time() {
        let store = FakeStore::default();
        let mut vault = Vault::new(store.clone());
        assert_eq!(vault.password("c1:zeppelin"), Ok(None));
        assert_eq!(vault.password("c1:zeppelin"), Ok(None));
        assert_eq!(store.reads(), vec![VAULT_ACCOUNT, "c1:zeppelin"]);
    }

    #[test]
    fn a_copy_gives_the_password_of_one_account_to_a_second_account() {
        let store = FakeStore::default();
        let mut vault = Vault::new(store.clone());
        vault.set("c1", "http").unwrap();
        vault.copy("c1", "c2").unwrap();
        vault.copy("no-password", "c3").unwrap();

        let mut next_start = Vault::new(store);
        assert_eq!(next_start.password("c2"), Ok(Some("http".to_string())));
        assert_eq!(next_start.password("c1"), Ok(Some("http".to_string())));
        assert_eq!(next_start.password("c3"), Ok(None));
    }

    #[test]
    fn delete_removes_one_account_and_keeps_the_others() {
        let store = FakeStore::default();
        let mut vault = Vault::new(store.clone());
        vault.set("c1", "http").unwrap();
        vault.set("c1:zeppelin", "login").unwrap();
        vault.delete("c1").unwrap();
        vault.delete("never-stored").unwrap();

        let mut next_start = Vault::new(store);
        assert_eq!(next_start.password("c1"), Ok(None));
        assert_eq!(next_start.password("c1:zeppelin"), Ok(Some("login".to_string())));
    }

    fn refusing(account: &'static str, items: &[(&str, &str)]) -> FakeStore {
        let store = FakeStore::with(items);
        *store.denied.lock().unwrap() = Some(account);
        store
    }

    const STORED: &str = r#"{"spark":"pw"}"#;

    #[test]
    fn a_refused_keychain_read_does_not_replace_the_stored_passwords() {
        let store = refusing(VAULT_ACCOUNT, &[(VAULT_ACCOUNT, STORED)]);
        let mut vault = Vault::new(store.clone());
        assert!(vault.password("spark").is_err());
        assert!(vault.set("other", "x").is_err());
        assert!(vault.delete("spark").is_err());
        assert!(vault.copy("spark", "other").is_err());
        assert_eq!(store.item(VAULT_ACCOUNT).as_deref(), Some(STORED));
    }

    #[test]
    fn a_refused_keychain_read_gives_one_prompt_until_the_cool_down_ends() {
        let store = refusing(VAULT_ACCOUNT, &[(VAULT_ACCOUNT, STORED)]);
        let mut vault = Vault::new(store.clone());
        for account in ["spark", "spark", "zeppelin"] {
            let message = vault.password(account).unwrap_err();
            assert!(message.contains("keychain"), "{message}");
        }
        assert_eq!(store.reads(), vec![VAULT_ACCOUNT]);

        *store.denied.lock().unwrap() = None;
        assert!(vault.password("spark").is_err());
        assert_eq!(store.reads().len(), 1);
        vault.cool_down = Duration::ZERO;
        assert_eq!(vault.password("spark"), Ok(Some("pw".to_string())));
    }

    #[test]
    fn a_refused_save_also_stops_the_prompts_of_requests() {
        let store = refusing(VAULT_ACCOUNT, &[(VAULT_ACCOUNT, STORED)]);
        let mut vault = Vault::new(store.clone());
        assert!(vault.set("spark", "new").is_err());
        assert!(vault.password("spark").is_err());
        assert_eq!(store.reads(), vec![VAULT_ACCOUNT]);
    }

    #[test]
    fn a_refused_read_of_an_older_item_is_not_a_missing_password() {
        let store = refusing("old", &[(VAULT_ACCOUNT, STORED), ("old", "legacy-pw")]);
        let mut vault = Vault::new(store.clone());
        assert!(vault.password("old").is_err());
        assert_eq!(vault.password("spark"), Ok(Some("pw".to_string())));

        *store.denied.lock().unwrap() = None;
        vault.end_cool_down();
        assert_eq!(vault.password("old"), Ok(Some("legacy-pw".to_string())));
    }

    #[test]
    fn unreadable_passwords_stay_in_the_keychain_and_out_of_the_error() {
        let store = FakeStore::with(&[(VAULT_ACCOUNT, r#""private""#)]);
        let mut vault = Vault::new(store.clone());
        let message = vault.password("spark").unwrap_err();
        assert!(!message.contains("private"), "{message}");
        assert!(vault.set("spark", "x").is_err());
        assert_eq!(store.item(VAULT_ACCOUNT).as_deref(), Some(r#""private""#));
    }
}
