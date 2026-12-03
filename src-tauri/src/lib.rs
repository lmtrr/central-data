mod sidecar;

use serde_json::Value;
use sidecar::SidecarClient;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::Manager;
use tokio::sync::Mutex;

struct SidecarState {
    client: Mutex<Option<Arc<SidecarClient>>>,
    resources_dir: Option<PathBuf>,
}

impl SidecarState {
    async fn client(&self) -> Result<Arc<SidecarClient>, String> {
        let mut guard = self.client.lock().await;
        let stale = guard.as_ref().map(|c| c.is_closed()).unwrap_or(true);
        if stale {
            *guard = Some(Arc::new(SidecarClient::spawn(self.resources_dir.as_ref())?));
        }
        Ok(guard.as_ref().expect("client just spawned").clone())
    }
}

#[tauri::command]
async fn sidecar_call(
    state: tauri::State<'_, SidecarState>,
    method: String,
    params: Value,
) -> Result<Value, String> {
    state.client().await?.call(&method, params).await
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let resources_dir = app.path().resource_dir().ok();
            app.manage(SidecarState {
                client: Mutex::new(None),
                resources_dir,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![sidecar_call])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(client) = app.state::<SidecarState>().client.blocking_lock().take() {
                    client.kill();
                }
            }
        });
}
