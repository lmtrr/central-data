//! The requests of the page to the sidecar.

#[cfg(target_os = "macos")]
use crate::certificates;
use crate::passwords::{add_stored_passwords, KeychainVault};
use crate::sidecar::{self, SidecarClient};
use crate::tunnel::{self, TunnelLease, TunnelState};
use crate::tunnel_params::{
    through_tunnel, tunnel_owner, tunnel_target, with_tunnel_port, without_failed_tunnel, SecondHost, ENDPOINT_KEY,
    PRIMARY_URL_KEYS, SECOND_HOSTS,
};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{Emitter, Manager};
use tokio::sync::Mutex;

const SIDECAR_NOTIFICATION_EVENT: &str = "sidecar-notification";

pub struct SidecarState {
    client: Mutex<Option<Arc<SidecarClient>>>,
    app: tauri::AppHandle,
    resources_dir: Option<PathBuf>,
    tunnels: TunnelState,
    pub vault: KeychainVault,
}

impl SidecarState {
    pub fn new(app: tauri::AppHandle, vault: KeychainVault) -> Self {
        Self {
            client: Mutex::new(None),
            resources_dir: app.path().resource_dir().ok(),
            app,
            tunnels: TunnelState::default(),
            vault,
        }
    }

    /// Ends the tunnels and the sidecar at the exit of the app.
    pub fn stop(&self) {
        self.tunnels.close_all();
        if let Some(client) = self.client.blocking_lock().take() {
            client.stop();
        }
    }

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
pub async fn sidecar_call(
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
pub fn loggable_error(error: &str) -> &str {
    match error.split_once(':') {
        Some((code, _)) if code.parse::<i64>().is_ok() => code,
        _ => error,
    }
}

pub async fn call_sidecar(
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
pub async fn tunnel_open(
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
pub fn tunnel_close(state: tauri::State<'_, SidecarState>, connection_id: String) {
    state.tunnels.close(&connection_id);
}

#[tauri::command]
pub fn tunnel_info(state: tauri::State<'_, SidecarState>, connection_id: String) -> Option<Value> {
    let (ssh_host, local_port) = state.tunnels.info(&connection_id)?;
    Some(serde_json::json!({ "sshHost": ssh_host, "localPort": local_port }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn checked_saves_require_confirmation_or_a_complete_server_copy() {
        for reply in [json!(null), json!({}), json!({"saved":false,"conflict":{"id":"a"}})] {
            assert!(validate_save_reply(&reply).is_err());
        }
        assert!(validate_save_reply(&json!({"saved":true})).is_ok());
        assert!(validate_save_reply(&json!({"saved":false,"conflict":{"id":"a","title":"","text":"two"}})).is_ok());
    }

    #[test]
    fn the_log_gets_the_code_of_a_sidecar_error_without_its_message() {
        assert_eq!(loggable_error("-32000: HTTP 401 from http://host/?user=me"), "-32000");
        assert_eq!(loggable_error("sidecar process exited"), "sidecar process exited");
    }
}
