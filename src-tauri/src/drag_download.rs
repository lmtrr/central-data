//! The download of a file that the user drags out of the window.

use crate::backend::{call_sidecar, SidecarState};
#[cfg(target_os = "macos")]
use crate::drag;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager};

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
    draft: &Path,
    dest: &Path,
) -> Result<PathBuf, String> {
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
    dest: &Path,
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

pub fn remove_drag_folders() {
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

    async fn run(&self, dest: PathBuf) -> Result<(), String> {
        let id = NEXT_DRAG_DOWNLOAD.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.notify(id, "started", None);
        let result = self.download(id, &dest).await;
        match &result {
            Ok(()) => self.notify(id, "finished", None),
            Err(e) => self.notify(id, "failed", Some(e.clone())),
        }
        result
    }

    async fn download(&self, id: u64, dest: &Path) -> Result<(), String> {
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
    fn start(&self, dest: PathBuf, done: drag::WriteDone) {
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
pub fn drag_file_promise(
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use crate::tunnel_params::{tunnel_target, ENDPOINT_KEY};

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
        let dest = Path::new("/Users/me/Desktop/a.csv");
        let params = promised_download_params("hdfs.download", json!({"path": "/a.csv"}), dest, None).unwrap();
        assert_eq!(params, json!({"path": "/a.csv", "dest": "/Users/me/Desktop/a.csv"}));
        assert!(promised_download_params("sftp.download", json!({"path": "/a.csv"}), dest, None).is_ok());
        assert!(promised_download_params("hdfs.upload", json!({}), dest, None).is_err());
        assert!(promised_download_params("hdfs.download", json!("text"), dest, None).is_err());
    }

    #[test]
    fn a_dragged_file_has_a_transfer_id_but_a_dragged_note_has_none() {
        let dest = Path::new("/tmp/a");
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
    fn a_dragged_s3_file_keeps_the_tunnel_of_its_connection() {
        let params = json!({"endpoint": "http://minio:9000", "tunnel": {"sshHost": "jump"}});
        let sent = promised_download_params("s3.download", params, Path::new("/tmp/a"), None).unwrap();
        assert_eq!(sent["tunnel"]["sshHost"], "jump");
        assert_eq!(tunnel_target(&sent, &[ENDPOINT_KEY]).unwrap(), Some(("minio".to_string(), 9000)));
    }
}
