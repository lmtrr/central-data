use std::collections::{HashMap, HashSet};

pub const VAULT_ACCOUNT: &str = "secrets";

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

enum Entries {
    NotLoaded,
    Loaded(HashMap<String, String>),
    Unavailable,
}

// macOS asks for permission one time for each keychain item. All passwords are in one item,
// so that the user gets one prompt.
pub struct Vault<S> {
    store: S,
    entries: Entries,
    missing: HashSet<String>,
}

impl<S: SecretStore> Vault<S> {
    pub fn new(store: S) -> Self {
        Self {
            store,
            entries: Entries::NotLoaded,
            missing: HashSet::new(),
        }
    }

    // The answer, if it is known without a keychain read.
    pub fn cached(&self, account: &str) -> Option<Option<String>> {
        match &self.entries {
            Entries::NotLoaded => None,
            Entries::Unavailable => Some(None),
            Entries::Loaded(map) => match map.get(account) {
                Some(password) => Some(Some(password.clone())),
                None => self.missing.contains(account).then_some(None),
            },
        }
    }

    pub fn password(&mut self, account: &str) -> Option<String> {
        if let Some(known) = self.cached(account) {
            return known;
        }
        if self.load().is_err() {
            return None;
        }
        if let Some(known) = self.cached(account) {
            return known;
        }
        self.adopt_legacy_item(account)
    }

    pub fn set(&mut self, account: &str, password: &str) -> Result<(), String> {
        let previous = self
            .loaded()?
            .insert(account.to_string(), password.to_string());
        if let Err(e) = self.save() {
            self.restore(account, previous);
            return Err(e);
        }
        self.missing.remove(account);
        let _ = self.store.delete(account);
        Ok(())
    }

    pub fn delete(&mut self, account: &str) -> Result<(), String> {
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
        match self.password(from) {
            Some(password) => self.set(to, &password),
            None => Ok(()),
        }
    }

    fn load(&mut self) -> Result<(), String> {
        if matches!(self.entries, Entries::Loaded(_)) {
            return Ok(());
        }
        let stored = self.store.get(VAULT_ACCOUNT).and_then(|json| match json {
            Some(json) => serde_json::from_str(&json).map_err(|e| e.to_string()),
            None => Ok(HashMap::new()),
        });
        match stored {
            Ok(map) => {
                self.entries = Entries::Loaded(map);
                Ok(())
            }
            Err(e) => {
                self.entries = Entries::Unavailable;
                Err(e)
            }
        }
    }

    fn loaded(&mut self) -> Result<&mut HashMap<String, String>, String> {
        self.load()?;
        match &mut self.entries {
            Entries::Loaded(map) => Ok(map),
            _ => Err("the keychain is not available".to_string()),
        }
    }

    fn save(&mut self) -> Result<(), String> {
        let json = serde_json::to_string(self.loaded()?).map_err(|e| e.to_string())?;
        self.store.set(VAULT_ACCOUNT, &json)
    }

    fn restore(&mut self, account: &str, previous: Option<String>) {
        let Entries::Loaded(map) = &mut self.entries else {
            return;
        };
        match previous {
            Some(password) => map.insert(account.to_string(), password),
            None => map.remove(account),
        };
    }

    // Older versions kept one keychain item for each account.
    fn adopt_legacy_item(&mut self, account: &str) -> Option<String> {
        let Ok(Some(password)) = self.store.get(account) else {
            self.missing.insert(account.to_string());
            return None;
        };
        if let Ok(map) = self.loaded() {
            map.insert(account.to_string(), password.clone());
        }
        if self.save().is_ok() {
            let _ = self.store.delete(account);
        }
        Some(password)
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
        deny_vault: bool,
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
            if self.deny_vault && account == VAULT_ACCOUNT {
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
        assert_eq!(next_start.password("spark").as_deref(), Some("pw-spark"));
        assert_eq!(next_start.password("zeppelin").as_deref(), Some("pw-zeppelin"));
        let read_items: Vec<String> = store
            .reads()
            .into_iter()
            .filter(|account| store.item(account).is_some())
            .collect();
        assert_eq!(read_items, vec![VAULT_ACCOUNT]);
    }

    #[test]
    fn a_password_from_an_older_version_moves_into_the_one_item() {
        let store = FakeStore::with(&[("spark", "legacy-pw")]);
        let mut vault = Vault::new(store.clone());
        assert_eq!(vault.password("spark").as_deref(), Some("legacy-pw"));
        assert_eq!(store.item("spark"), None);

        let mut next_start = Vault::new(store.clone());
        store.reads.lock().unwrap().clear();
        assert_eq!(next_start.password("spark").as_deref(), Some("legacy-pw"));
        assert_eq!(store.reads(), vec![VAULT_ACCOUNT]);
    }

    #[test]
    fn an_account_without_a_password_is_looked_up_one_time() {
        let store = FakeStore::default();
        let mut vault = Vault::new(store.clone());
        assert_eq!(vault.password("c1:zeppelin"), None);
        assert_eq!(vault.password("c1:zeppelin"), None);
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
        assert_eq!(next_start.password("c2").as_deref(), Some("http"));
        assert_eq!(next_start.password("c1").as_deref(), Some("http"));
        assert_eq!(next_start.password("c3"), None);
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
        assert_eq!(next_start.password("c1"), None);
        assert_eq!(next_start.password("c1:zeppelin").as_deref(), Some("login"));
    }

    #[test]
    fn a_refused_keychain_read_does_not_replace_the_stored_passwords() {
        let mut store = FakeStore::with(&[(VAULT_ACCOUNT, r#"{"spark":"pw"}"#)]);
        store.deny_vault = true;
        let mut vault = Vault::new(store.clone());
        assert_eq!(vault.password("spark"), None);
        assert!(vault.set("other", "x").is_err());
        assert_eq!(store.item(VAULT_ACCOUNT).as_deref(), Some(r#"{"spark":"pw"}"#));
        assert_eq!(store.reads().iter().filter(|a| *a == VAULT_ACCOUNT).count(), 2);
    }
}
