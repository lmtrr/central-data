//! Protects the file with the connections and settings. The store plugin reads a damaged file as an empty one,
//! and then the next save would remove all connections.

use crate::write_export;
use serde::Serialize;
use serde_json::Value;
use std::io::{self, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

const STATE_FILE: &str = "connections.json";
const BACKUP_FILE: &str = "connections.backup.json";
const STATE_KEY: &str = "state";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Problem {
    /// The file was damaged. The app moved it to `file`.
    Damaged { file: String, restored: bool },
    Unreadable { reason: String },
}

fn has_state(bytes: &[u8]) -> bool {
    serde_json::from_slice::<Value>(bytes).is_ok_and(|v| v[STATE_KEY].is_object())
}

fn is_readable(bytes: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Map<String, Value>>(bytes).is_ok()
}

fn check(dir: &Path) -> io::Result<Option<Problem>> {
    let path = dir.join(STATE_FILE);
    let backup = dir.join(BACKUP_FILE);
    let bytes = match std::fs::read(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        read => read?,
    };
    if is_readable(&bytes) {
        if has_state(&bytes) {
            if let Err(e) = write_export(&backup, |file| file.write_all(&bytes)) {
                log::warn!("cannot write the backup of the settings: {e}");
            }
        }
        return Ok(None);
    }
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs());
    let file = format!("connections.damaged-{seconds}.json");
    std::fs::rename(&path, dir.join(&file))?;
    let copy = std::fs::read(&backup).unwrap_or_default();
    let restored = has_state(&copy);
    if restored {
        write_export(&path, |file| file.write_all(&copy))?;
    }
    Ok(Some(Problem::Damaged { file, restored }))
}

/// Call this before the page can open the store.
pub fn prepare(app: &tauri::App) {
    let problem = app
        .path()
        .app_data_dir()
        .map_err(io::Error::other)
        .and_then(|dir| check(&dir))
        .unwrap_or_else(|e| Some(Problem::Unreadable { reason: e.to_string() }));
    if let Some(problem) = &problem {
        log::warn!("the saved state has a problem: {problem:?}");
    }
    app.manage(StateProblem(problem));
}

pub struct StateProblem(Option<Problem>);

#[tauri::command]
pub fn saved_state_problem(problem: tauri::State<'_, StateProblem>) -> Option<Problem> {
    problem.0.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = r#"{"state":{"connections":[]}}"#;

    #[test]
    fn a_damaged_file_gets_replaced_by_the_copy_of_the_last_start() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(STATE_FILE);
        std::fs::write(&path, GOOD).unwrap();
        assert_eq!(check(dir.path()).unwrap(), None);
        for damaged in ["", &GOOD[..12]] {
            std::fs::write(&path, damaged).unwrap();
            let Some(Problem::Damaged { file, restored: true }) = check(dir.path()).unwrap() else {
                panic!("the file was not restored");
            };
            assert_eq!(std::fs::read_to_string(&path).unwrap(), GOOD);
            assert_eq!(std::fs::read_to_string(dir.path().join(file)).unwrap(), damaged);
        }
    }

    #[test]
    fn a_damaged_file_without_a_copy_stays_under_a_different_name() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(STATE_FILE), "{").unwrap();
        let Some(Problem::Damaged { file, restored: false }) = check(dir.path()).unwrap() else {
            panic!("the damage was not found");
        };
        assert!(dir.path().join(file).exists());
        assert!(!dir.path().join(STATE_FILE).exists());
    }

    #[test]
    fn a_file_without_a_state_keeps_the_copy() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(BACKUP_FILE), GOOD).unwrap();
        std::fs::write(dir.path().join(STATE_FILE), "{}").unwrap();
        assert_eq!(check(dir.path()).unwrap(), None);
        assert_eq!(std::fs::read_to_string(dir.path().join(BACKUP_FILE)).unwrap(), GOOD);
    }

    #[test]
    fn a_first_start_has_no_problem() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(check(&dir.path().join("missing")).unwrap(), None);
    }
}
