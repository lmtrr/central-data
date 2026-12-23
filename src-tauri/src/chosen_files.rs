use base64::{prelude::BASE64_STANDARD, Engine};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::Wry;
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};
use tempfile::NamedTempFile;

const MAX_BYTES: u64 = 5 * 1024 * 1024;
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

fn chosen(file: Option<FilePath>) -> Result<Option<PathBuf>, String> {
    file.map(|f| f.into_path().map_err(|e| e.to_string()))
        .transpose()
}

fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("Missing export directory")?;
    let mut file = NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    file.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

fn decode_png(data: &str) -> Result<Vec<u8>, String> {
    let bytes = BASE64_STANDARD.decode(data).map_err(|e| e.to_string())?;
    if !bytes.starts_with(PNG_SIGNATURE) {
        return Err("The image is not a PNG file.".into());
    }
    Ok(bytes)
}

fn read(path: &Path) -> Result<String, String> {
    let mut text = String::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(MAX_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    if text.len() as u64 > MAX_BYTES {
        return Err("The file is too large.".into());
    }
    Ok(text)
}

/// The result is false when the user closes the dialog.
async fn save(dialog: FileDialogBuilder<Wry>, bytes: Vec<u8>) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || match chosen(dialog.blocking_save_file())? {
        Some(path) => write(&path, &bytes).map(|()| true),
        None => Ok(false),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The result is false when the user closes the dialog.
#[tauri::command]
pub async fn save_json(app: tauri::AppHandle, name: String, text: String) -> Result<bool, String> {
    let dialog = app
        .dialog()
        .file()
        .add_filter("JSON", &["json"])
        .set_file_name(name);
    save(dialog, text.into_bytes()).await
}

/// `data` is Base64 text. The result is false when the user closes the dialog.
#[tauri::command]
pub async fn save_png(app: tauri::AppHandle, name: String, data: String) -> Result<bool, String> {
    let bytes = decode_png(&data)?;
    let dialog = app
        .dialog()
        .file()
        .add_filter("PNG", &["png"])
        .set_file_name(name);
    save(dialog, bytes).await
}

/// The result is `None` when the user closes the dialog.
#[tauri::command]
pub async fn open_json(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let dialog = app.dialog().file().add_filter("JSON", &["json"]);
    tokio::task::spawn_blocking(move || {
        chosen(dialog.blocking_pick_file())?
            .map(|path| read(&path))
            .transpose()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_file_replaces_the_old_one_and_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("connections.json");
        write(&path, b"old and longer").unwrap();
        write(&path, b"{}").unwrap();
        assert_eq!(read(&path).unwrap(), "{}");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_saved_png_has_the_decoded_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chart.png");
        let image = [PNG_SIGNATURE, &[0, 255, 128]].concat();
        write(&path, &decode_png(&BASE64_STANDARD.encode(&image)).unwrap()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), image);
    }

    #[test]
    fn data_that_is_not_a_png_is_refused() {
        assert!(decode_png(&BASE64_STANDARD.encode("GIF89a")).is_err());
        assert!(decode_png("not Base64").is_err());
    }

    #[test]
    fn a_file_over_the_limit_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large.json");
        std::fs::write(&path, vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        assert!(read(&path).is_err());
    }
}
