//! Writes warnings and errors to a file in the log folder of the app, and to stderr.

use log::LevelFilter;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_log::{attach_logger, Builder, RotationStrategy, Target, TargetKind};
use tauri_plugin_opener::OpenerExt;

const LOG_FILE_NAME: &str = "central-data";
const MAX_FILE_BYTES: u128 = 2_000_000;
const OLD_FILES: usize = 3;
const FILE_LEVEL: LevelFilter = LevelFilter::Warn;
const STDERR_LEVEL_ENV: &str = "RUST_LOG";

fn builder(stderr_level: LevelFilter, file: Option<TargetKind>) -> Builder {
    // Debug messages can contain notebook code, so they never go to the file.
    let file = file.map(|kind| Target::new(kind).filter(|m| m.level() <= FILE_LEVEL));
    let stderr = Target::new(TargetKind::Stderr).filter(move |m| m.level() <= stderr_level);
    Builder::new()
        .level(stderr_level.max(FILE_LEVEL))
        .max_file_size(MAX_FILE_BYTES)
        .rotation_strategy(RotationStrategy::KeepSome(OLD_FILES))
        .targets(file.into_iter().chain([stderr]))
}

pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let stderr_level = std::env::var(STDERR_LEVEL_ENV)
        .ok()
        .and_then(|level| level.parse().ok())
        .unwrap_or(FILE_LEVEL);
    let file = TargetKind::LogDir { file_name: Some(LOG_FILE_NAME.to_string()) };
    // A log folder that is not writable must not stop the app.
    let logger = builder(stderr_level, Some(file)).split(app).or_else(|e| {
        eprintln!("cannot open the log file: {e}");
        builder(stderr_level, None).split(app)
    });
    let attached = logger
        .map_err(|e| e.to_string())
        .and_then(|(_, level, logger)| attach_logger(level, logger).map_err(|e| e.to_string()));
    if let Err(e) = attached {
        eprintln!("cannot start the log: {e}");
    }
}

#[tauri::command]
pub async fn reveal_logs(app: AppHandle) -> Result<(), String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use log::{Level, Log, Record};

    fn file_logger(dir: &std::path::Path) -> Box<dyn Log> {
        let app = tauri::test::mock_app();
        let file = TargetKind::Folder {
            path: dir.to_path_buf(),
            file_name: Some(LOG_FILE_NAME.to_string()),
        };
        let (_, _, logger) = builder(LevelFilter::Off, Some(file)).split(app.handle()).unwrap();
        logger
    }

    fn write(logger: &dyn Log, level: Level, text: &str) {
        logger.log(&Record::builder().level(level).args(format_args!("{text}")).build());
        logger.flush();
    }

    #[test]
    fn the_log_file_has_warnings_and_errors_only() {
        let dir = tempfile::tempdir().unwrap();
        let logger = file_logger(dir.path());
        write(&*logger, Level::Error, "an error");
        write(&*logger, Level::Warn, "a warning");
        write(&*logger, Level::Debug, "notebook code");
        let text = std::fs::read_to_string(dir.path().join("central-data.log")).unwrap();
        assert!(text.contains("an error") && text.contains("a warning"), "{text}");
        assert!(!text.contains("notebook code"), "{text}");
    }

    #[test]
    fn old_log_files_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        let logger = file_logger(dir.path());
        let half_a_file = "x".repeat(MAX_FILE_BYTES as usize / 2 + 1);
        for _ in 0..OLD_FILES + 4 {
            write(&*logger, Level::Warn, &half_a_file);
        }
        let sizes: Vec<u64> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().metadata().unwrap().len())
            .collect();
        assert_eq!(sizes.len(), OLD_FILES + 1);
        assert!(sizes.iter().all(|size| u128::from(*size) <= MAX_FILE_BYTES), "{sizes:?}");
    }
}
