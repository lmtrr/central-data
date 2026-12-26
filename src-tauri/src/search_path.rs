//! The PATH of the programs that the app starts.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// The shell of the user adds these folders, but macOS starts an app without them. Without them, ssh does not find
/// the program of a ProxyCommand, and the AWS SDK does not find the program of a `credential_process`.
const USER_FOLDERS: [&str; 3] = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"];
const HOME_FOLDER: &str = ".local/bin";

/// Call this before the app starts a thread, because the environment is not safe for a change by one of several threads.
pub fn add_user_folders() {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let home = std::env::var_os("HOME").map(PathBuf::from);
    std::env::set_var("PATH", with_user_folders(&path, home.as_deref()));
}

/// The folders come last, so they do not replace a program of the system.
fn with_user_folders(path: &OsStr, home: Option<&Path>) -> OsString {
    let mut folders: Vec<PathBuf> = std::env::split_paths(path).collect();
    let added = USER_FOLDERS.iter().map(PathBuf::from).chain(home.map(|home| home.join(HOME_FOLDER)));
    for folder in added {
        if !folders.contains(&folder) {
            folders.push(folder);
        }
    }
    std::env::join_paths(folders).unwrap_or_else(|_| path.to_os_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folders_of_the_user_come_after_the_folders_of_the_system() {
        let path = with_user_folders(OsStr::new("/usr/bin:/usr/local/bin:/bin"), Some(Path::new("/Users/me")));
        assert_eq!(path, "/usr/bin:/usr/local/bin:/bin:/opt/homebrew/bin:/opt/local/bin:/Users/me/.local/bin");
    }
}
