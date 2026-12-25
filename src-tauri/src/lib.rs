#[cfg(target_os = "macos")]
mod certificates;
mod chosen_files;
mod device_auth;
#[cfg(target_os = "macos")]
mod drag;
mod links;
mod logs;
mod open_files;
mod lsp;
mod result_files;
mod result_pages;
#[cfg(target_os = "macos")]
mod typed_text;
mod saved_state;
mod quit;
mod secrets;
mod sidecar;
mod ssh_hosts;
mod tunnel;

use serde_json::Value;
use sidecar::SidecarClient;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::menu::Menu;
use tauri::{Emitter, Manager};
use tokio::sync::Mutex;
use tunnel::{TunnelLease, TunnelState};

const KEYCHAIN_SERVICE: &str = "dev.centraldata.desktop";
const MAIN_WINDOW: &str = "main";
const QUIT_MENU_ID: &str = "quit";

type KeychainVault = Arc<std::sync::Mutex<secrets::Vault<secrets::Keychain>>>;

const SIDECAR_NOTIFICATION_EVENT: &str = "sidecar-notification";

fn write_export(
    path: &Path,
    write: impl FnOnce(&mut std::fs::File) -> io::Result<()>,
) -> io::Result<()> {
    let mut file = chosen_files::draft_of(path)?;
    write(file.as_file_mut())?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

#[tauri::command]
async fn export_result_csv(app: tauri::AppHandle, csv: String) -> Result<bool, String> {
    let Some(path) = result_files::destination(&app).await? else {
        return Ok(false);
    };
    tokio::task::spawn_blocking(move || write_export(&path, |file| file.write_all(csv.as_bytes())))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(true)
}

struct SidecarState {
    client: Mutex<Option<Arc<SidecarClient>>>,
    app: tauri::AppHandle,
    resources_dir: Option<PathBuf>,
    tunnels: TunnelState,
    vault: KeychainVault,
}

impl SidecarState {
    #[cfg(target_os = "macos")]
    async fn trusted_certificates(&self) -> Option<PathBuf> {
        certificates::export(self.app.path().app_cache_dir().ok()?).await
    }

    #[cfg(not(target_os = "macos"))]
    async fn trusted_certificates(&self) -> Option<PathBuf> {
        None
    }

    async fn client(&self) -> Result<Arc<SidecarClient>, String> {
        let mut guard = self.client.lock().await;
        let stale = guard.as_ref().map(|c| c.is_closed()).unwrap_or(true);
        if stale {
            let app = self.app.clone();
            let forward: sidecar::NotificationHandler = Arc::new(move |notification| {
                if let Err(e) = app.emit(SIDECAR_NOTIFICATION_EVENT, notification) {
                    log::warn!("cannot forward a sidecar notification: {e}");
                }
            });
            let certificates = self.trusted_certificates().await;
            *guard = Some(Arc::new(SidecarClient::spawn(
                self.resources_dir.as_ref(),
                certificates.as_deref(),
                forward,
            )?));
        }
        Ok(guard.as_ref().expect("client just spawned").clone())
    }
}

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

async fn add_stored_passwords<S: secrets::SecretStore + 'static>(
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

const PRIMARY_URL_KEYS: [&str; 2] = ["baseUrl", "url"];
const STANDBY_URL_KEY: &str = "standbyUrl";
const STANDBY_ERROR_KEY: &str = "standbyError";

struct SecondHost {
    url_key: &'static str,
    tunnel_kind: &'static str,
}

// Some services have data on more hosts. These hosts are behind the same SSH host as the main one.
const SECOND_HOSTS: [SecondHost; 7] = [
    // The second ResourceManager or NameNode of a cluster. One of the two is in standby.
    SecondHost { url_key: STANDBY_URL_KEY, tunnel_kind: tunnel::STANDBY_KIND },
    // HDFS file data comes from a DataNode.
    SecondHost { url_key: "dataNodeUrl", tunnel_kind: "datanode" },
    // The logs of a YARN container are on a NodeManager, and later on the JobHistory server.
    SecondHost { url_key: "nodeUrl", tunnel_kind: "node" },
    SecondHost { url_key: "historyUrl", tunnel_kind: "history" },
    // The logs of a Spark executor come from the master, or from the NodeManager and the JobHistory server of YARN.
    SecondHost { url_key: "masterUrl", tunnel_kind: "spark-master" },
    SecondHost { url_key: "nodeManagerUrl", tunnel_kind: "spark-node" },
    SecondHost { url_key: "jobHistoryUrl", tunnel_kind: "spark-history" },
];
const TUNNEL_HOSTS_KEY: &str = "tunnelHosts";
const ENDPOINT_KEY: &str = "endpoint";
const TUNNEL_PORT_KEY: &str = "tunnelPort";

fn rewrite_url_param(params: Value, key: &str, local_port: u16) -> Value {
    let Value::Object(mut map) = params else {
        return params;
    };
    let Some(Value::String(raw)) = map.get(key) else {
        return Value::Object(map);
    };
    let Ok(mut parsed) = url::Url::parse(raw) else {
        return Value::Object(map);
    };
    if parsed.set_host(Some("127.0.0.1")).is_err() || parsed.set_port(Some(local_port)).is_err() {
        return Value::Object(map);
    }
    let mut rewritten = parsed.to_string();
    if parsed.path() == "/" && !raw.ends_with('/') && rewritten.ends_with('/') {
        rewritten.pop();
    }
    map.insert(key.to_string(), Value::String(rewritten));
    Value::Object(map)
}

// The sidecar needs the real address for the Host header and for the name in the TLS certificate.
fn through_tunnel(params: Value, keys: &[&str], local_port: u16) -> Value {
    let authority = keys
        .iter()
        .find_map(|key| url::Url::parse(params.get(key)?.as_str()?).ok())
        .and_then(|url| {
            let host = url.host_str()?;
            Some(match url.port() {
                Some(port) => format!("{host}:{port}"),
                None => host.to_string(),
            })
        });
    let mut params = keys
        .iter()
        .fold(params, |params, key| rewrite_url_param(params, key, local_port));
    if let Some(authority) = authority {
        params[TUNNEL_HOSTS_KEY][local_port.to_string()] = Value::String(authority);
    }
    params
}

// A request can work without the second server. Its URL must not stay, because the sidecar would connect without the tunnel.
fn without_failed_tunnel(mut params: Value, url_key: &str, error: String) -> Result<Value, String> {
    if url_key != STANDBY_URL_KEY {
        return Err(error);
    }
    log::warn!("cannot open the tunnel to the second server: {}", loggable_error(&error));
    if let Some(map) = params.as_object_mut() {
        map.remove(url_key);
        map.insert(STANDBY_ERROR_KEY.to_string(), Value::String(error));
    }
    Ok(params)
}

// The endpoint does not change, because the S3 signature, the Host header and the temporary links use it.
fn with_tunnel_port(mut params: Value, local_port: u16) -> Value {
    params[TUNNEL_PORT_KEY] = Value::from(local_port);
    params
}

// The host and port that a tunnel must reach for the first of the keys that is in the params.
fn tunnel_target(params: &Value, keys: &[&str]) -> Result<Option<(String, u16)>, String> {
    let Some(raw) = keys.iter().find_map(|key| params.get(key)?.as_str()) else {
        return Ok(None);
    };
    let parsed = url::Url::parse(raw).map_err(|e| format!("bad connection url: {e}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "connection url has no host".to_string())?
        .to_string();
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "connection url has no port".to_string())?;
    Ok(Some((host, port)))
}

/// A connection test has a separate tunnel, so that it does not change the tunnel that the connection uses.
fn tunnel_owner<'a>(params: &'a Value, connection_id: &'a str) -> &'a str {
    params.pointer("/tunnel/id").and_then(Value::as_str).unwrap_or(connection_id)
}

fn ensure_tunnel(
    state: &SidecarState,
    connection_id: &str,
    second_kind: Option<&str>,
    params: &Value,
    keys: &[&str],
) -> Result<Option<TunnelLease>, String> {
    let Some(ssh_host) = params
        .pointer("/tunnel/sshHost")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    else {
        return Ok(None);
    };
    let Some((remote_host, remote_port)) = tunnel_target(params, keys)? else {
        return Ok(None);
    };
    let owner = tunnel_owner(params, connection_id);
    let tunnel_id = match second_kind {
        Some(kind) => tunnel::second_tunnel_id(owner, kind, &remote_host, remote_port),
        None => owner.to_string(),
    };
    let tunnels = &state.tunnels;
    tokio::task::block_in_place(|| {
        tunnels
            .open(&tunnel_id, ssh_host, &remote_host, remote_port)
            .map(Some)
    })
}

#[tauri::command]
async fn sidecar_call(
    state: tauri::State<'_, SidecarState>,
    method: String,
    params: Value,
    connection_id: Option<String>,
) -> Result<Value, String> {
    let checked_save = method == "zeppelin.paragraph.update" && params.get("expected").is_some();
    let result = call_sidecar(&state, &method, params, connection_id.as_deref()).await?;
    if checked_save {
        validate_save_reply(&result)?;
    }
    Ok(result)
}

fn validate_save_reply(result: &Value) -> Result<(), String> {
    match result["saved"].as_bool() {
        Some(true) => Ok(()),
        Some(false) if ["id", "text", "title"].iter().all(|key| result["conflict"][*key].is_string()) => Ok(()),
        _ => Err("The sidecar did not confirm the save. Check the server copy.".into()),
    }
}

// The message of a sidecar error can contain a URL, a path or a query. The log gets only its code.
fn loggable_error(error: &str) -> &str {
    match error.split_once(':') {
        Some((code, _)) if code.parse::<i64>().is_ok() => code,
        _ => error,
    }
}

async fn call_sidecar(
    state: &SidecarState,
    method: &str,
    params: Value,
    connection_id: Option<&str>,
) -> Result<Value, String> {
    let mut params = params;
    // The request uses the tunnels until its answer arrives.
    let mut leases = Vec::new();
    if let Some(conn_id) = connection_id {
        if let Some(lease) = ensure_tunnel(state, conn_id, None, &params, &PRIMARY_URL_KEYS)? {
            params = through_tunnel(params, &PRIMARY_URL_KEYS, lease.local_port);
            leases.push(lease);
        } else if let Some(lease) = ensure_tunnel(state, conn_id, None, &params, &[ENDPOINT_KEY])? {
            params = with_tunnel_port(params, lease.local_port);
            leases.push(lease);
        }
        for SecondHost { url_key, tunnel_kind } in SECOND_HOSTS {
            match ensure_tunnel(state, conn_id, Some(tunnel_kind), &params, &[url_key]) {
                Ok(Some(lease)) => {
                    params = through_tunnel(params, &[url_key], lease.local_port);
                    leases.push(lease);
                }
                Ok(None) => {}
                Err(e) => params = without_failed_tunnel(params, url_key, e)?,
            }
        }
    }
    let params = add_stored_passwords(&state.vault, connection_id, params).await?;
    let r = state.client().await?.call(method, params).await;
    drop(leases);
    match &r {
        Ok(_) => log::debug!("[sidecar_call] {method} -> ok"),
        Err(e) => log::warn!("[sidecar_call] {method} -> err: {}", loggable_error(e)),
    }
    r
}

#[tauri::command]
async fn tunnel_open(
    state: tauri::State<'_, SidecarState>,
    connection_id: String,
    ssh_host: String,
    remote_host: String,
    remote_port: u16,
) -> Result<u16, String> {
    let tunnels = &state.tunnels;
    tokio::task::block_in_place(|| {
        tunnels
            .open(&connection_id, &ssh_host, &remote_host, remote_port)
            .map(|lease| lease.local_port)
    })
}

#[tauri::command]
fn tunnel_close(state: tauri::State<'_, SidecarState>, connection_id: String) {
    state.tunnels.close(&connection_id);
}

#[tauri::command]
fn tunnel_info(state: tauri::State<'_, SidecarState>, connection_id: String) -> Option<Value> {
    let (ssh_host, local_port) = state.tunnels.info(&connection_id)?;
    Some(serde_json::json!({ "sshHost": ssh_host, "localPort": local_port }))
}

#[tauri::command]
fn ssh_hosts() -> Vec<String> {
    ssh_hosts::ssh_hosts()
}

#[tauri::command]
async fn secrets_set(
    state: tauri::State<'_, SidecarState>,
    passwords: std::collections::HashMap<String, String>,
) -> Result<(), String> {
    with_vault(&state.vault, move |vault| vault.set_all(passwords)).await
}

#[tauri::command]
async fn secret_delete(
    state: tauri::State<'_, SidecarState>,
    connection_id: String,
) -> Result<(), String> {
    with_vault(&state.vault, move |vault| vault.delete(&connection_id)).await
}

// A duplicate of a connection gets the passwords of the connection.
#[tauri::command]
async fn secret_copy(
    state: tauri::State<'_, SidecarState>,
    from: String,
    to: String,
) -> Result<(), String> {
    with_vault(&state.vault, move |vault| vault.copy(&from, &to)).await
}

#[tauri::command]
async fn secret_exists(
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
async fn secret_reveal(
    state: tauri::State<'_, SidecarState>,
    connection_id: String,
    reason: String,
) -> Result<Option<String>, String> {
    reveal_password(&state.vault, connection_id, device_confirms(&reason)).await
}

const DRAG_TRANSFER_METHODS: [&str; 4] = ["hdfs.download", "sftp.download", "s3.download", "azure.download"];
const DRAG_NOTE_EXPORT_METHOD: &str = "zeppelin.note.export";
const DRAG_DOWNLOAD_EVENT: &str = "drag-download";
const DEST_PARAM: &str = "dest";
const TRANSFER_ID_PARAM: &str = "transferId";
const DEFAULT_DRAG_NAME: &str = "download";

// "/" and ":" are path separators for macOS.
fn file_name_for_drag(name: &str) -> String {
    let clean = name.trim().replace(['/', ':'], "-");
    if clean.is_empty() {
        return DEFAULT_DRAG_NAME.to_string();
    }
    clean
}

// A drop must not replace a file of the user. Finder uses the same "name 2" form.
// An empty file reserves the name, because exFAT has no rename that keeps an existing file.
fn publish_download(
    draft: &std::path::Path,
    dest: &std::path::Path,
) -> Result<std::path::PathBuf, String> {
    let stem = dest.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let extension = dest
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let other_names = (2u32..).map(|n| dest.with_file_name(format!("{stem} {n}{extension}")));
    for candidate in std::iter::once(dest.to_path_buf()).chain(other_names) {
        match std::fs::File::create_new(&candidate) {
            Ok(_) => {
                return std::fs::rename(draft, &candidate)
                    .inspect_err(|_| drop(std::fs::remove_file(&candidate)))
                    .map(|()| candidate)
                    .map_err(|e| e.to_string())
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("no free file name".to_string())
}

fn gives_a_file(method: &str) -> bool {
    method == DRAG_NOTE_EXPORT_METHOD || DRAG_TRANSFER_METHODS.contains(&method)
}

// The export of a note has no progress and no stop.
fn drag_transfer_id(method: &str, id: u64) -> Option<String> {
    DRAG_TRANSFER_METHODS.contains(&method).then(|| format!("drag-{id}"))
}

fn promised_download_params(
    method: &str,
    params: Value,
    dest: &std::path::Path,
    transfer_id: Option<&str>,
) -> Result<Value, String> {
    if !gives_a_file(method) {
        return Err(format!("{method} does not give a file"));
    }
    let Value::Object(mut map) = params else {
        return Err("the parameters of a download must be an object".to_string());
    };
    let dest = Value::String(dest.to_string_lossy().into_owned());
    map.insert(DEST_PARAM.to_string(), dest);
    if let Some(transfer_id) = transfer_id {
        map.insert(TRANSFER_ID_PARAM.to_string(), Value::from(transfer_id));
    }
    Ok(Value::Object(map))
}

static NEXT_DRAG_DOWNLOAD: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DragDownload {
    id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    transfer_id: Option<String>,
    name: String,
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

static DRAG_FOLDERS: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

/// Keeps the folder of a running drag download in a list, because the exit of the app does not drop its task.
struct DragFolder(PathBuf);

impl DragFolder {
    fn list(folder: &Path) -> Self {
        DRAG_FOLDERS.lock().unwrap().push(folder.to_path_buf());
        Self(folder.to_path_buf())
    }
}

impl Drop for DragFolder {
    fn drop(&mut self) {
        DRAG_FOLDERS.lock().unwrap().retain(|folder| *folder != self.0);
    }
}

fn remove_drag_folders() {
    for folder in DRAG_FOLDERS.lock().unwrap().drain(..) {
        let _ = std::fs::remove_dir_all(folder);
    }
}

// The download of a file that the user dragged out of the window. It starts at the drop.
#[derive(Clone)]
struct PromisedDownload {
    app: tauri::AppHandle,
    name: String,
    method: String,
    params: Value,
    connection_id: Option<String>,
}

impl PromisedDownload {
    fn notify(&self, id: u64, state: &'static str, error: Option<String>) {
        let event = DragDownload {
            id,
            transfer_id: drag_transfer_id(&self.method, id),
            name: self.name.clone(),
            state,
            error,
        };
        if let Err(e) = self.app.emit(DRAG_DOWNLOAD_EVENT, event) {
            log::warn!("[drag] cannot report the download state: {e}");
        }
    }

    async fn run(&self, dest: std::path::PathBuf) -> Result<(), String> {
        let id = NEXT_DRAG_DOWNLOAD.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.notify(id, "started", None);
        let result = self.download(id, &dest).await;
        match &result {
            Ok(()) => self.notify(id, "finished", None),
            Err(e) => self.notify(id, "failed", Some(e.clone())),
        }
        result
    }

    async fn download(&self, id: u64, dest: &std::path::Path) -> Result<(), String> {
        let folder = dest.parent().ok_or("the destination has no folder")?;
        let draft_folder = tempfile::Builder::new()
            .prefix(".central-data-")
            .tempdir_in(folder)
            .map_err(|e| e.to_string())?;
        let _listed = DragFolder::list(draft_folder.path());
        let draft = draft_folder.path().join("download");
        let transfer_id = drag_transfer_id(&self.method, id);
        let params = promised_download_params(&self.method, self.params.clone(), &draft, transfer_id.as_deref())?;
        let state = self.app.state::<SidecarState>();
        call_sidecar(&state, &self.method, params, self.connection_id.as_deref()).await?;
        publish_download(&draft, dest).map(|_| ())
    }

    #[cfg(target_os = "macos")]
    fn start(&self, dest: std::path::PathBuf, done: drag::WriteDone) {
        let download = self.clone();
        tauri::async_runtime::spawn(async move {
            let result = download.run(dest).await;
            // AppKit gave the completion block on the main thread. Call it there.
            if let Err(e) = download.app.run_on_main_thread(move || done(result)) {
                log::warn!("[drag] cannot complete the file promise: {e}");
            }
        });
    }
}

#[tauri::command]
fn drag_file_promise(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    name: String,
    method: String,
    params: Value,
    connection_id: Option<String>,
) -> Result<(), String> {
    if !gives_a_file(&method) {
        return Err(format!("{method} does not give a file"));
    }
    let name = file_name_for_drag(&name);
    #[cfg(target_os = "macos")]
    {
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                let download = PromisedDownload {
                    app,
                    name: name.clone(),
                    method,
                    params,
                    connection_id,
                };
                let file = drag::PromisedFile {
                    name,
                    write: Box::new(move |dest, done| download.start(dest, done)),
                };
                let started = target
                    .ns_window()
                    .map_err(|e| e.to_string())
                    .and_then(|ns_window| drag::start_promise_drag(ns_window, file));
                if let Err(e) = started {
                    log::warn!("[drag] {e}");
                }
            })
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, window, name, params, connection_id);
        Err("A drag out of the window is available on macOS only.".to_string())
    }
}

/// The default menu, but Quit closes the window. Then the page saves drafts and settings first,
/// and the app ends after its last window.
fn app_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    #[cfg(target_os = "macos")]
    if let Some(tauri::menu::MenuItemKind::Submenu(app_submenu)) = menu.items()?.first() {
        let last = app_submenu.items()?.len().saturating_sub(1);
        app_submenu.remove_at(last)?;
        let title = format!("Quit {}", app.package_info().name);
        app_submenu.append(&tauri::menu::MenuItem::with_id(
            app,
            QUIT_MENU_ID,
            title,
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
    }
    Ok(menu)
}

#[cfg(not(debug_assertions))]
fn show_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let shown = window
        .unminimize()
        .and_then(|()| window.show())
        .and_then(|()| window.set_focus());
    if let Err(e) = shown {
        log::warn!("cannot show the window for a second start: {e}");
    }
}

pub fn run() {
    #[cfg(target_os = "macos")]
    typed_text::leave_typed_text_alone();
    let open_files = open_files::raise_limit();
    let builder = tauri::Builder::default();
    // Two copies overwrite the settings of each other. A debug build can still run next to the
    // installed app. The plugin must be the first one.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _folder| {
        show_main_window(app)
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(links::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // Keeps the size and the position of the window between starts.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .menu(app_menu)
        .on_menu_event(|app, event| {
            if event.id() != QUIT_MENU_ID {
                return;
            }
            let closed = app
                .get_webview_window(MAIN_WINDOW)
                .map(|window| window.close());
            if !matches!(closed, Some(Ok(()))) {
                app.exit(0);
            }
        })
        .setup(|app| {
            logs::start(app.handle());
            saved_state::prepare(app);
            #[cfg(target_os = "macos")]
            quit::ask_during_transfers(app.handle());
            if let Err(e) = open_files {
                log::warn!("cannot raise the limit of open files: {e}");
            }
            let resources_dir = app.path().resource_dir().ok();
            app.manage(lsp::LspState::default());
            app.manage(result_files::Exports::default());
            app.manage(result_pages::Pages::default());
            app.manage(SidecarState {
                client: Mutex::new(None),
                app: app.handle().clone(),
                resources_dir,
                tunnels: TunnelState::default(),
                vault: Arc::new(std::sync::Mutex::new(secrets::Vault::new(secrets::Keychain {
                    service: KEYCHAIN_SERVICE,
                }))),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sidecar_call,
            export_result_csv,
            saved_state::saved_state_problem,
            saved_state::back_up_saved_state,
            chosen_files::save_json,
            chosen_files::save_png,
            chosen_files::open_json,
            result_files::start_csv,
            result_files::start_log,
            result_files::append_export,
            result_files::finish_export,
            result_pages::snapshot_result,
            result_pages::inspect_tables,
            result_pages::notebook_sources,
            result_pages::result_page,
            result_pages::query_result,
            result_pages::export_saved_csv,
            result_pages::close_result,
            secrets_set,
            secret_delete,
            secret_copy,
            secret_exists,
            secret_reveal,
            tunnel_open,
            tunnel_close,
            tunnel_info,
            ssh_hosts,
            drag_file_promise,
            quit::set_transfers_running,
            logs::reveal_logs,
            lsp::lsp_status,
            lsp::lsp_install,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
            lsp::lsp_write_file,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app.state::<SidecarState>();
                state.tunnels.close_all();
                let mut guard = state.client.blocking_lock();
                if let Some(client) = guard.take() {
                    client.stop();
                }
                app.state::<result_files::Exports>().discard_all();
                remove_drag_folders();
                app.state::<lsp::LspState>().stop_all();
            }
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn checked_saves_require_confirmation_or_a_complete_server_copy() {
        use serde_json::json;
        for reply in [json!(null), json!({}), json!({"saved":false,"conflict":{"id":"a"}})] {
            assert!(super::validate_save_reply(&reply).is_err());
        }
        assert!(super::validate_save_reply(&json!({"saved":true})).is_ok());
        assert!(super::validate_save_reply(&json!({"saved":false,"conflict":{"id":"a","title":"","text":"two"}})).is_ok());
    }

    use super::*;
    use serde_json::json;

    #[test]
    fn failed_export_keeps_the_previous_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("result.csv");
        std::fs::write(&path, "previous").unwrap();
        let result = write_export(&path, |file| {
            file.write_all(b"partial")?;
            Err(io::Error::other("out of space"))
        });
        assert!(result.is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "previous");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn successful_export_replaces_the_previous_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("result.csv");
        std::fs::write(&path, "previous").unwrap();
        write_export(&path, |file| file.write_all(b"id\r\n001")).unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "id\r\n001");
    }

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

    #[cfg(target_os = "macos")]
    #[test]
    fn the_text_changes_of_webkit_are_registered_as_off() {
        use objc2_foundation::{NSString, NSUserDefaults};
        typed_text::leave_typed_text_alone();
        let defaults = NSUserDefaults::standardUserDefaults();
        for key in typed_text::WEBKIT_TEXT_CHANGES {
            let key = NSString::from_str(key);
            assert!(defaults.objectForKey(&key).is_some(), "{key} is not registered");
            assert!(!defaults.boolForKey(&key), "{key} is on");
        }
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

    #[test]
    fn the_log_gets_the_code_of_a_sidecar_error_without_its_message() {
        assert_eq!(loggable_error("-32000: HTTP 401 from http://host/?user=me"), "-32000");
        assert_eq!(loggable_error("sidecar process exited"), "sidecar process exited");
    }

    #[test]
    fn a_dragged_file_name_has_no_path_separators_and_is_not_empty() {
        assert_eq!(file_name_for_drag("ETL: daily/weekly.zpln"), "ETL- daily-weekly.zpln");
        assert_eq!(file_name_for_drag("  "), "download");
    }

    #[test]
    fn a_drop_does_not_replace_a_file_that_is_already_there() {
        let dir = tempfile::tempdir().unwrap();
        let wanted = dir.path().join("note.zpln");
        for (content, name) in [("1", "note.zpln"), ("2", "note 2.zpln"), ("3", "note 3.zpln")] {
            let draft = dir.path().join("draft");
            std::fs::write(&draft, content).unwrap();
            let published = publish_download(&draft, &wanted).unwrap();
            assert_eq!(published, dir.path().join(name));
        }
        assert!(publish_download(&dir.path().join("missing"), &wanted).is_err());
        assert_eq!(std::fs::read_to_string(&wanted).unwrap(), "1");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
    }

    #[test]
    fn a_drag_runs_only_a_download_method_and_adds_the_destination() {
        let dest = std::path::Path::new("/Users/me/Desktop/a.csv");
        let params = promised_download_params("hdfs.download", json!({"path": "/a.csv"}), dest, None).unwrap();
        assert_eq!(params, json!({"path": "/a.csv", "dest": "/Users/me/Desktop/a.csv"}));
        assert!(promised_download_params("sftp.download", json!({"path": "/a.csv"}), dest, None).is_ok());
        assert!(promised_download_params("hdfs.upload", json!({}), dest, None).is_err());
        assert!(promised_download_params("hdfs.download", json!("text"), dest, None).is_err());
    }

    #[test]
    fn a_dragged_file_has_a_transfer_id_but_a_dragged_note_has_none() {
        let dest = std::path::Path::new("/tmp/a");
        let sent = |method: &str| {
            let id = drag_transfer_id(method, 7);
            promised_download_params(method, json!({}), dest, id.as_deref()).unwrap()
        };
        for method in ["hdfs.download", "sftp.download", "s3.download", "azure.download"] {
            assert_eq!(sent(method), json!({"dest": "/tmp/a", "transferId": "drag-7"}));
        }
        assert_eq!(sent("zeppelin.note.export"), json!({"dest": "/tmp/a"}));
    }

    #[test]
    fn the_exit_removes_the_folder_of_a_running_drag_download() {
        let place = tempfile::tempdir().unwrap();
        let [running, ended] = ["running", "ended"].map(|name| place.path().join(name));
        for folder in [&running, &ended] {
            std::fs::create_dir(folder).unwrap();
        }
        let _listed = DragFolder::list(&running);
        drop(DragFolder::list(&ended));
        remove_drag_folders();
        assert!(!running.exists());
        assert!(ended.exists());
    }

    #[test]
    fn through_tunnel_replaces_host_and_port() {
        let params =
            through_tunnel(json!({"baseUrl": "http://spark.internal:18080"}), &PRIMARY_URL_KEYS, 51234);
        assert_eq!(params["baseUrl"], "http://127.0.0.1:51234");
    }

    #[test]
    fn through_tunnel_keeps_scheme_and_path() {
        let params = through_tunnel(
            json!({"url": "https://example.com/zeppelin", "other": 1}),
            &PRIMARY_URL_KEYS,
            54444,
        );
        assert_eq!(params["url"], "https://127.0.0.1:54444/zeppelin");
        assert_eq!(params["tunnelHosts"]["54444"], "example.com");
        assert_eq!(params["other"], 1);
    }

    #[test]
    fn the_data_node_url_gets_its_own_tunnel_target_and_port() {
        let params = json!({
            "baseUrl": "http://namenode:9870",
            "dataNodeUrl": "http://datanode:9864",
        });
        assert_eq!(
            tunnel_target(&params, &PRIMARY_URL_KEYS).unwrap(),
            Some(("namenode".to_string(), 9870))
        );
        assert_eq!(
            tunnel_target(&params, &["dataNodeUrl"]).unwrap(),
            Some(("datanode".to_string(), 9864))
        );
        let params = through_tunnel(params, &PRIMARY_URL_KEYS, 50001);
        let params = through_tunnel(params, &["dataNodeUrl"], 50002);
        assert_eq!(params["baseUrl"], "http://127.0.0.1:50001");
        assert_eq!(params["dataNodeUrl"], "http://127.0.0.1:50002");
        assert_eq!(
            params["tunnelHosts"],
            json!({"50001": "namenode:9870", "50002": "datanode:9864"})
        );
    }

    #[test]
    fn the_standby_url_gets_its_own_tunnel_target_and_port() {
        let standby = SECOND_HOSTS.iter().find(|host| host.tunnel_kind == "standby").unwrap();
        let params = json!({
            "baseUrl": "http://rm1:8088",
            "standbyUrl": "http://rm2:8088",
        });
        assert_eq!(
            tunnel_target(&params, &[standby.url_key]).unwrap(),
            Some(("rm2".to_string(), 8088))
        );
        let params = through_tunnel(params, &PRIMARY_URL_KEYS, 50001);
        let params = through_tunnel(params, &[standby.url_key], 50002);
        assert_eq!(params["baseUrl"], "http://127.0.0.1:50001");
        assert_eq!(params["standbyUrl"], "http://127.0.0.1:50002");
        assert_eq!(
            params["tunnelHosts"],
            json!({"50001": "rm1:8088", "50002": "rm2:8088"})
        );
    }

    #[test]
    fn each_log_server_of_a_spark_connection_gets_its_own_tunnel() {
        let mut kinds = std::collections::HashSet::new();
        for url_key in ["masterUrl", "nodeManagerUrl", "jobHistoryUrl"] {
            let host = SECOND_HOSTS.iter().find(|host| host.url_key == url_key).expect(url_key);
            assert!(kinds.insert(host.tunnel_kind), "{url_key} shares its kind");
        }
    }

    #[test]
    fn only_a_failed_tunnel_of_the_standby_server_lets_the_request_continue() {
        let params = json!({"baseUrl": "http://127.0.0.1:50001", "standbyUrl": "http://rm2:8088"});
        let failed = |url_key| without_failed_tunnel(params.clone(), url_key, "no tunnel".into());
        assert_eq!(
            failed("standbyUrl").unwrap(),
            json!({"baseUrl": "http://127.0.0.1:50001", "standbyError": "no tunnel"})
        );
        assert_eq!(failed("dataNodeUrl").unwrap_err(), "no tunnel");
    }

    #[test]
    fn an_s3_endpoint_gets_a_tunnel_port_and_keeps_its_address() {
        let params = json!({"endpoint": "https://minio.internal", "bucket": "logs"});
        assert_eq!(tunnel_target(&params, &PRIMARY_URL_KEYS).unwrap(), None);
        assert_eq!(
            tunnel_target(&params, &[ENDPOINT_KEY]).unwrap(),
            Some(("minio.internal".to_string(), 443))
        );
        assert_eq!(
            with_tunnel_port(params, 50001),
            json!({"endpoint": "https://minio.internal", "bucket": "logs", "tunnelPort": 50001})
        );
    }

    #[test]
    fn a_dragged_s3_file_keeps_the_tunnel_of_its_connection() {
        let params = json!({"endpoint": "http://minio:9000", "tunnel": {"sshHost": "jump"}});
        let sent = promised_download_params("s3.download", params, std::path::Path::new("/tmp/a"), None).unwrap();
        assert_eq!(sent["tunnel"]["sshHost"], "jump");
        assert_eq!(tunnel_target(&sent, &[ENDPOINT_KEY]).unwrap(), Some(("minio".to_string(), 9000)));
    }

    #[test]
    fn a_connection_test_has_its_own_tunnel() {
        let params = json!({"tunnel": {"sshHost": "jump", "id": "test-1"}});
        assert_eq!(tunnel_owner(&params, "conn"), "test-1");
        assert_eq!(tunnel_owner(&json!({"tunnel": {"sshHost": "jump"}}), "conn"), "conn");
    }

    #[test]
    fn params_without_a_data_node_url_need_no_second_tunnel() {
        let params = json!({"baseUrl": "http://namenode:9870"});
        assert_eq!(tunnel_target(&params, &["dataNodeUrl"]).unwrap(), None);
    }

    #[test]
    fn through_tunnel_uses_explicit_port_when_given() {
        let params = through_tunnel(json!({"baseUrl": "http://h:4040/api/v1"}), &PRIMARY_URL_KEYS, 50001);
        assert_eq!(params["baseUrl"], "http://127.0.0.1:50001/api/v1");
    }
}
