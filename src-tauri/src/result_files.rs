use crate::chosen_files::draft_of;
use std::collections::HashMap;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::Wry;
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};
use tempfile::NamedTempFile;

async fn ask(dialog: FileDialogBuilder<Wry>) -> Result<Option<PathBuf>, String> {
    // The user can keep the dialog open for a long time. An async worker must stay free for other calls.
    tokio::task::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|e| e.to_string())?
        .map(|file| file.into_path().map_err(|e| e.to_string()))
        .transpose()
}

pub async fn destination(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    let dialog = app.dialog().file();
    ask(dialog.add_filter("CSV", &["csv"]).set_file_name("result.csv")).await
}

pub fn write_export(
    path: &Path,
    write: impl FnOnce(&mut std::fs::File) -> io::Result<()>,
) -> io::Result<()> {
    let mut file = draft_of(path)?;
    write(file.as_file_mut())?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

#[tauri::command]
pub async fn export_result_csv(app: tauri::AppHandle, csv: String) -> Result<bool, String> {
    let Some(path) = destination(&app).await? else {
        return Ok(false);
    };
    tokio::task::spawn_blocking(move || write_export(&path, |file| file.write_all(csv.as_bytes())))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(true)
}

#[derive(Default)]
pub struct Exports {
    next: AtomicU32,
    files: Mutex<HashMap<u32, (PathBuf, NamedTempFile)>>,
}

impl Exports {
    fn open(&self, path: PathBuf) -> Result<u32, String> {
        let file = draft_of(&path).map_err(|e| e.to_string())?;
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.files.lock().unwrap().insert(id, (path, file));
        Ok(id)
    }

    fn append(&self, id: u32, text: &str) -> Result<(), String> {
        let mut files = self.files.lock().unwrap();
        let (_, file) = files.get_mut(&id).ok_or("Export closed")?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())
    }

    /// The exit of the app does not drop its state, so the partial files must go before it.
    pub fn discard_all(&self) {
        self.files.lock().unwrap().clear();
    }

    fn finish(&self, id: u32, commit: bool) -> Result<(), String> {
        let (path, file) = self
            .files
            .lock()
            .unwrap()
            .remove(&id)
            .ok_or("Export closed")?;
        if !commit {
            return Ok(());
        }
        file.as_file().sync_all().map_err(|e| e.to_string())?;
        file.persist(path).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[tauri::command]
pub async fn start_csv(
    app: tauri::AppHandle,
    state: tauri::State<'_, Exports>,
) -> Result<Option<u32>, String> {
    destination(&app).await?.map(|path| state.open(path)).transpose()
}

#[tauri::command]
pub async fn start_log(
    app: tauri::AppHandle,
    state: tauri::State<'_, Exports>,
    name: String,
) -> Result<Option<u32>, String> {
    let path = ask(app.dialog().file().set_file_name(name)).await?;
    path.map(|path| state.open(path)).transpose()
}

#[tauri::command]
pub async fn append_export(
    state: tauri::State<'_, Exports>,
    id: u32,
    text: String,
) -> Result<(), String> {
    state.append(id, &text)
}

#[tauri::command]
pub async fn finish_export(
    state: tauri::State<'_, Exports>,
    id: u32,
    commit: bool,
) -> Result<(), String> {
    state.finish(id, commit)
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn an_export_that_is_open_at_the_exit_leaves_no_file() {
        let dir = tempfile::tempdir().unwrap();
        let state = Exports::default();
        let id = state.open(dir.path().join("test.csv")).unwrap();
        state.append(id, "id").unwrap();
        state.discard_all();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn an_export_has_the_permission_of_a_new_file_or_of_the_replaced_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let mode = |name: &str| std::fs::metadata(dir.path().join(name)).unwrap().permissions().mode();
        std::fs::write(dir.path().join("usual"), "").unwrap();
        let state = Exports::default();
        let batches = |name: &str| {
            let id = state.open(dir.path().join(name)).unwrap();
            state.finish(id, true).unwrap();
        };
        let at_once = |name: &str| write_export(&dir.path().join(name), |_| Ok(())).unwrap();
        for (name, export) in [("batches.csv", &batches as &dyn Fn(&str)), ("at_once.csv", &at_once)] {
            export(name);
            assert_eq!(mode(name), mode("usual"), "{name}");
            std::fs::set_permissions(dir.path().join(name), std::fs::Permissions::from_mode(0o640)).unwrap();
            export(name);
            assert_eq!(mode(name) & 0o777, 0o640, "{name}");
        }
    }

    #[test]
    fn publish_only_completed_batches() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.csv");
        let state = Exports::default();
        for commit in [false, true] {
            let id = state.open(path.clone()).unwrap();
            state.append(id, "id").unwrap();
            state.append(id, "\r\n001").unwrap();
            assert!(!path.exists());
            state.finish(id, commit).unwrap();
            assert_eq!(path.exists(), commit);
            assert!(state.append(id, "late").is_err());
        }
        assert_eq!(std::fs::read_to_string(path).unwrap(), "id\r\n001");
    }
}
