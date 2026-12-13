use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

const PAGE_ROWS: usize = 100;

struct Snapshot {
    file: File,
    boundaries: Vec<u64>,
}

impl Snapshot {
    fn create(data: &str) -> io::Result<Self> {
        let mut file = tempfile::tempfile()?;
        file.write_all(data.as_bytes())?;
        let mut boundaries = vec![0];
        for (i, (offset, _)) in data.match_indices('\n').enumerate() {
            if (i + 1) % PAGE_ROWS == 0 {
                boundaries.push(offset as u64 + 1);
            }
        }
        if boundaries.last() != Some(&(data.len() as u64)) {
            boundaries.push(data.len() as u64);
        }
        Ok(Self { file, boundaries })
    }

    fn read(&mut self, page: usize) -> io::Result<String> {
        if page >= self.boundaries.len() - 1 {
            return Err(io::Error::other("Invalid result page"));
        }
        let start = self.boundaries[page];
        self.file.seek(SeekFrom::Start(start))?;
        let mut result = String::new();
        (&self.file)
            .take(self.boundaries[page + 1] - start)
            .read_to_string(&mut result)?;
        Ok(result)
    }
}

#[derive(Default)]
pub struct Pages {
    next: AtomicU32,
    snapshots: Mutex<HashMap<u32, Snapshot>>,
}

#[tauri::command]
pub async fn snapshot_result(
    state: tauri::State<'_, Pages>,
    data: String,
) -> Result<(u32, usize), String> {
    let snapshot = tokio::task::spawn_blocking(move || Snapshot::create(&data))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let pages = snapshot.boundaries.len() - 1;
    let id = state.next.fetch_add(1, Ordering::Relaxed);
    state.snapshots.lock().unwrap().insert(id, snapshot);
    Ok((id, pages))
}

#[tauri::command]
pub async fn result_page(
    state: tauri::State<'_, Pages>,
    id: u32,
    page: usize,
) -> Result<String, String> {
    state
        .snapshots
        .lock()
        .unwrap()
        .get_mut(&id)
        .ok_or("Result closed")?
        .read(page)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn close_result(state: tauri::State<'_, Pages>, id: u32) {
    state.snapshots.lock().unwrap().remove(&id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_pages_out_of_order_without_splitting_utf8_or_blank_rows() {
        let first = "01\t\u{e9}\r\n\n".repeat(PAGE_ROWS / 2);
        let mut snapshot = Snapshot::create(&(first.clone() + "last\t")).unwrap();
        assert_eq!(snapshot.read(1).unwrap(), "last\t");
        assert_eq!(snapshot.read(0).unwrap(), first);
        assert!(snapshot.read(2).is_err());
        assert!(Snapshot::create(&first).unwrap().read(1).is_err());
    }
}
