//! Runs language servers as child processes and moves LSP messages between them and the frontend.
//! The servers live in the data folder of the app. The app installs them on request.

mod install;
mod layout;
mod server;

use install::{install, run_step};
use layout::{Layout, ServerKind};
use serde::Serialize;
use server::LspServer;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::Manager;
use tokio::process::Command;
use tokio::sync::Mutex;

#[derive(Default)]
pub struct LspState {
    servers: Mutex<HashMap<u32, Arc<LspServer>>>,
    next_id: AtomicU32,
}

impl LspState {
    pub fn stop_all(&self) {
        let servers: Vec<_> = self.servers.blocking_lock().drain().collect();
        tauri::async_runtime::block_on(async {
            let mut stops = tokio::task::JoinSet::new();
            for (_, server) in servers {
                stops.spawn(async move { server.stop().await });
            }
            while stops.join_next().await.is_some() {}
        });
    }
}

fn layout(app: &tauri::AppHandle, version: &str) -> Result<Layout, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    Layout::new(&dir, &cache, version)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspStatus {
    installed: bool,
    workspace: String,
    python_path: Option<String>,
}

#[tauri::command]
pub fn lsp_status(
    app: tauri::AppHandle,
    kind: ServerKind,
    version: String,
) -> Result<LspStatus, String> {
    let layout = layout(&app, &version)?;
    Ok(LspStatus {
        installed: layout.is_installed(kind),
        workspace: url::Url::from_file_path(layout.workspace(kind))
            .map_err(|_| "Invalid language server workspace")?
            .to_string(),
        python_path: (kind == ServerKind::Python)
            .then(|| layout.python().to_string_lossy().into_owned()),
    })
}

#[tauri::command]
pub async fn lsp_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, LspState>,
    kind: ServerKind,
    version: String,
    on_message: Channel<String>,
) -> Result<u32, String> {
    let layout = layout(&app, &version)?;
    let command = layout.server_command(kind)?;
    let workspace = layout.workspace(kind);
    if kind == ServerKind::Scala && !workspace.join(".bsp/scala-cli.json").exists() {
        // Metals needs a build target before it can analyse a new notebook.
        run_step(
            Command::new(layout.scala_cli())
                .current_dir(workspace)
                .env("JAVA_HOME", layout.java_home().ok_or("Missing Metals JDK")?)
                .args(["setup-ide", "."]),
            &|line| log::debug!("scala-cli: {line}"),
        )
        .await?;
    }
    let server = LspServer::spawn(command, move |message| {
        if let Err(e) = on_message.send(message) {
            log::warn!("cannot forward a language server message: {e}");
        }
    })?;
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    state.servers.lock().await.insert(id, Arc::new(server));
    Ok(id)
}

#[tauri::command]
pub async fn lsp_send(
    state: tauri::State<'_, LspState>,
    id: u32,
    message: String,
) -> Result<(), String> {
    let server = state.servers.lock().await.get(&id).cloned();
    server
        .ok_or("The language server is not running")?
        .send(&message)
        .await
}

#[tauri::command]
pub async fn lsp_stop(state: tauri::State<'_, LspState>, id: u32) -> Result<(), String> {
    // A separate `let` releases the map lock before the stop.
    let server = state.servers.lock().await.remove(&id);
    if let Some(server) = server {
        server.stop().await;
    }
    Ok(())
}

/// A file of the workspace. Metals compiles the file on the disk, not the text of the editor.
#[tauri::command]
pub async fn lsp_write_file(
    app: tauri::AppHandle,
    kind: ServerKind,
    version: String,
    name: String,
    text: String,
) -> Result<String, String> {
    if !is_plain_file_name(&name) {
        return Err(format!("Not a valid file name: {name}"));
    }
    let workspace = layout(&app, &version)?.workspace(kind);
    tokio::fs::create_dir_all(&workspace)
        .await
        .map_err(|e| e.to_string())?;
    let path = workspace.join(name);
    tokio::fs::write(&path, text)
        .await
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn is_plain_file_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

#[tauri::command]
pub async fn lsp_install(
    app: tauri::AppHandle,
    kind: ServerKind,
    version: String,
    packages: Vec<String>,
    on_progress: Channel<String>,
) -> Result<(), String> {
    let progress = move |line: String| {
        let _ = on_progress.send(line);
    };
    install(&layout(&app, &version)?, kind, &packages, &progress).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_workspace_file_name_has_no_path() {
        assert!(is_plain_file_name("note-2N9M2K968.sc"));
        for bad in ["", "../x.sc", "a/b.sc", ".hidden", "a b.sc"] {
            assert!(!is_plain_file_name(bad), "{bad}");
        }
    }
}
