//! The passwords of the connections, from the keychain to the requests.

use crate::backend::SidecarState;
#[cfg(target_os = "macos")]
use crate::device_auth;
use crate::secrets;
use serde_json::Value;
use std::sync::Arc;

pub type KeychainVault = Arc<std::sync::Mutex<secrets::Vault<secrets::Keychain>>>;

struct Login {
    user_key: &'static str,
    password_key: &'static str,
    /// The keychain account is the connection ID and this suffix.
    account_suffix: &'static str,
}

const LOGINS: [Login; 3] = [
    Login { user_key: "username", password_key: "password", account_suffix: "" },
    Login { user_key: "zeppelinUser", password_key: "zeppelinPassword", account_suffix: ":zeppelin" },
    Login { user_key: "registryUsername", password_key: "registryPassword", account_suffix: ":registry" },
];

fn has_text(params: &Value, key: &str) -> bool {
    params.get(key).and_then(Value::as_str).is_some_and(|s| !s.is_empty())
}

// The params have a user name only when the connection has a login. Without a login, a refused
// keychain prompt must not stop the request.
// A password in the params comes from the connection form and is newer than the keychain.
fn needs_password(params: &Value, login: &Login) -> bool {
    let anonymous = login.user_key == "zeppelinUser"
        && params.get("zeppelinAnonymous").and_then(Value::as_bool) == Some(true);
    has_text(params, login.user_key) && !has_text(params, login.password_key) && !anonymous
}

pub async fn add_stored_passwords<S: secrets::SecretStore + 'static>(
    vault: &Arc<std::sync::Mutex<secrets::Vault<S>>>,
    connection_id: Option<&str>,
    mut params: Value,
) -> Result<Value, String> {
    let Some(id) = connection_id else {
        return Ok(params);
    };
    let logins: Vec<&Login> = LOGINS.iter().filter(|login| needs_password(&params, login)).collect();
    if logins.is_empty() {
        return Ok(params);
    }
    let accounts = logins.iter().map(|login| format!("{id}{}", login.account_suffix)).collect();
    let stored = keychain_passwords(vault, accounts, KEYCHAIN_WAIT).await?;
    for (login, password) in logins.iter().zip(stored) {
        if let Some(password) = password {
            params[login.password_key] = Value::String(password);
        }
    }
    Ok(params)
}

const KEYCHAIN_WAIT: std::time::Duration = std::time::Duration::from_secs(120);
const KEYCHAIN_NO_ANSWER: &str =
    "The keychain did not answer. Allow access to the keychain in the macOS prompt, then try again.";

// The keychain read can wait for the answer of the user to a macOS prompt. A request that goes out
// before that answer has no password, and the server rejects it. Thus the request waits.
async fn keychain_passwords<S: secrets::SecretStore + 'static>(
    vault: &Arc<std::sync::Mutex<secrets::Vault<S>>>,
    accounts: Vec<String>,
    wait: std::time::Duration,
) -> Result<Vec<Option<String>>, String> {
    let known: Option<Vec<Result<Option<String>, String>>> = vault
        .try_lock()
        .ok()
        .and_then(|v| accounts.iter().map(|a| v.cached(a)).collect());
    if let Some(known) = known {
        return known.into_iter().collect();
    }
    let vault = vault.clone();
    let lookup = tokio::task::spawn_blocking(move || {
        let mut vault = vault.lock().unwrap();
        accounts.iter().map(|a| vault.password(a)).collect()
    });
    match tokio::time::timeout(wait, lookup).await {
        Ok(Ok(passwords)) => passwords,
        _ => Err(KEYCHAIN_NO_ANSWER.to_string()),
    }
}

// The stored password goes to the page only after the user of the Mac confirms.
async fn reveal_password<S, F>(
    vault: &Arc<std::sync::Mutex<secrets::Vault<S>>>,
    account: String,
    confirmed: F,
) -> Result<Option<String>, String>
where
    S: secrets::SecretStore + 'static,
    F: std::future::Future<Output = Result<bool, String>>,
{
    if !confirmed.await? {
        return Ok(None);
    }
    // A lock that is not free means that a keychain read is in progress.
    if let Ok(mut vault) = vault.try_lock() {
        vault.end_cool_down();
    }
    let mut found = keychain_passwords(vault, vec![account], KEYCHAIN_WAIT).await?;
    Ok(found.pop().flatten())
}

async fn with_vault<T: Send + 'static>(
    vault: &KeychainVault,
    action: impl FnOnce(&mut secrets::Vault<secrets::Keychain>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let vault = vault.clone();
    tokio::task::spawn_blocking(move || action(&mut vault.lock().unwrap()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn secrets_set(
    state: tauri::State<'_, SidecarState>,
    passwords: std::collections::HashMap<String, String>,
) -> Result<(), String> {
    with_vault(&state.vault, move |vault| vault.set_all(passwords)).await
}

#[tauri::command]
pub async fn secret_delete(
    state: tauri::State<'_, SidecarState>,
    connection_id: String,
) -> Result<(), String> {
    with_vault(&state.vault, move |vault| vault.delete(&connection_id)).await
}

// A duplicate of a connection gets the passwords of the connection.
#[tauri::command]
pub async fn secret_copy(
    state: tauri::State<'_, SidecarState>,
    from: String,
    to: String,
) -> Result<(), String> {
    with_vault(&state.vault, move |vault| vault.copy(&from, &to)).await
}

#[tauri::command]
pub async fn secret_exists(
    state: tauri::State<'_, SidecarState>,
    connection_id: String,
) -> Result<bool, String> {
    let found = keychain_passwords(&state.vault, vec![connection_id], KEYCHAIN_WAIT).await?;
    Ok(found.into_iter().flatten().next().is_some())
}

#[cfg(target_os = "macos")]
async fn device_confirms(reason: &str) -> Result<bool, String> {
    device_auth::confirm(reason).await
}

#[cfg(not(target_os = "macos"))]
async fn device_confirms(_reason: &str) -> Result<bool, String> {
    Err("A password can be shown on macOS only.".to_string())
}

// The result is null when the user closes the prompt of the device.
#[tauri::command]
pub async fn secret_reveal(
    state: tauri::State<'_, SidecarState>,
    connection_id: String,
    reason: String,
) -> Result<Option<String>, String> {
    reveal_password(&state.vault, connection_id, device_confirms(&reason)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct SlowStore(std::time::Duration);

    impl secrets::SecretStore for SlowStore {
        fn get(&self, account: &str) -> Result<Option<String>, String> {
            std::thread::sleep(self.0);
            let vault = account == secrets::VAULT_ACCOUNT;
            Ok(vault.then(|| r#"{"c1":"pw"}"#.to_string()))
        }
        fn set(&self, _account: &str, _value: &str) -> Result<(), String> {
            Ok(())
        }
        fn delete(&self, _account: &str) -> Result<(), String> {
            Ok(())
        }
    }

    fn slow_vault(delay_ms: u64) -> Arc<std::sync::Mutex<secrets::Vault<SlowStore>>> {
        let store = SlowStore(std::time::Duration::from_millis(delay_ms));
        Arc::new(std::sync::Mutex::new(secrets::Vault::new(store)))
    }

    #[derive(Clone, Default)]
    struct CountingStore(Arc<std::sync::atomic::AtomicUsize>);

    impl CountingStore {
        fn reads(&self) -> usize {
            self.0.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    impl secrets::SecretStore for CountingStore {
        fn get(&self, account: &str) -> Result<Option<String>, String> {
            self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let vault = account == secrets::VAULT_ACCOUNT;
            Ok(vault.then(|| r#"{"c1":"pw"}"#.to_string()))
        }
        fn set(&self, _account: &str, _value: &str) -> Result<(), String> {
            Ok(())
        }
        fn delete(&self, _account: &str) -> Result<(), String> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_password_is_revealed_only_after_the_device_confirms() {
        let store = CountingStore::default();
        let vault = Arc::new(std::sync::Mutex::new(secrets::Vault::new(store.clone())));

        let cancelled = reveal_password(&vault, "c1".into(), async { Ok(false) }).await;
        assert_eq!(cancelled, Ok(None));
        let failed = reveal_password(&vault, "c1".into(), async { Err("no login password".to_string()) }).await;
        assert_eq!(failed, Err("no login password".to_string()));
        assert_eq!(store.reads(), 0, "the keychain is not read without a confirmation");

        let shown = reveal_password(&vault, "c1".into(), async { Ok(true) }).await;
        assert_eq!(shown, Ok(Some("pw".to_string())));
    }

    struct FixedStore;

    impl secrets::SecretStore for FixedStore {
        fn get(&self, account: &str) -> Result<Option<String>, String> {
            let vault = account == secrets::VAULT_ACCOUNT;
            Ok(vault.then(|| r#"{"c1":"http","c1:zeppelin":"zp","c1:registry":"rp"}"#.to_string()))
        }
        fn set(&self, _account: &str, _value: &str) -> Result<(), String> {
            Ok(())
        }
        fn delete(&self, _account: &str) -> Result<(), String> {
            Ok(())
        }
    }

    struct RefusingStore;

    impl secrets::SecretStore for RefusingStore {
        fn get(&self, _account: &str) -> Result<Option<String>, String> {
            Err("User canceled the operation".to_string())
        }
        fn set(&self, _account: &str, _value: &str) -> Result<(), String> {
            panic!("a refused read must not lead to a write")
        }
        fn delete(&self, _account: &str) -> Result<(), String> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_refused_keychain_read_is_an_error_and_not_an_empty_password() {
        let vault = Arc::new(std::sync::Mutex::new(secrets::Vault::new(RefusingStore)));
        for _ in 0..2 {
            let passwords = keychain_passwords(&vault, vec!["c1".into()], KEYCHAIN_WAIT).await;
            let message = passwords.expect_err("the request must not go out without its password");
            assert!(message.contains("keychain"), "{message}");
        }
    }

    #[tokio::test]
    async fn a_request_without_a_login_does_not_need_the_keychain() {
        let vault = Arc::new(std::sync::Mutex::new(secrets::Vault::new(RefusingStore)));
        for params in [
            json!({"baseUrl": "http://x"}),
            json!({"username": "", "zeppelinUser": ""}),
            json!({"username": "me", "password": "typed"}),
            json!({"zeppelinUser": "me", "zeppelinPassword": "typed"}),
            json!({"zeppelinUser": "me", "zeppelinAnonymous": true}),
        ] {
            let sent = add_stored_passwords(&vault, Some("c1"), params.clone()).await;
            assert_eq!(sent, Ok(params));
        }
        let login = json!({"username": "me"});
        assert_eq!(add_stored_passwords(&vault, None, login.clone()).await, Ok(login.clone()));
        let cancel = json!({"id": "drag-1"});
        assert_eq!(add_stored_passwords(&vault, None, cancel.clone()).await, Ok(cancel));
        assert!(add_stored_passwords(&vault, Some("c1"), login).await.is_err());
    }

    #[tokio::test]
    async fn each_login_gets_its_own_stored_password() {
        let vault = Arc::new(std::sync::Mutex::new(secrets::Vault::new(FixedStore)));
        let add = |params| add_stored_passwords(&vault, Some("c1"), params);
        assert_eq!(
            add(json!({"zeppelinUser": "z"})).await,
            Ok(json!({"zeppelinUser": "z", "zeppelinPassword": "zp"}))
        );
        assert_eq!(
            add(json!({"username": "u", "zeppelinUser": "z"})).await,
            Ok(json!({"username": "u", "zeppelinUser": "z", "password": "http", "zeppelinPassword": "zp"}))
        );
        assert_eq!(
            add(json!({"registryUsername": "r", "password": ""})).await,
            Ok(json!({"registryUsername": "r", "password": "", "registryPassword": "rp"}))
        );
        assert_eq!(
            add(json!({"username": "u", "password": ""})).await,
            Ok(json!({"username": "u", "password": "http"}))
        );
        assert_eq!(add(json!({"username": "u", "password": "typed"})).await.unwrap()["password"], "typed");
    }

    #[tokio::test]
    async fn a_request_waits_for_the_answer_of_the_keychain() {
        let wait = std::time::Duration::from_secs(5);
        let passwords = keychain_passwords(&slow_vault(300), vec!["c1".into()], wait).await;
        assert_eq!(passwords, Ok(vec![Some("pw".to_string())]));
    }

    #[tokio::test]
    async fn a_keychain_without_an_answer_is_an_error_and_not_an_empty_password() {
        let wait = std::time::Duration::from_millis(20);
        let passwords = keychain_passwords(&slow_vault(300), vec!["c1".into()], wait).await;
        let message = passwords.expect_err("the request must not go out without its password");
        assert!(message.contains("keychain"), "{message}");
    }
}
