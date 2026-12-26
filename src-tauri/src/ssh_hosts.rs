//! Finds the names of the `Host` lines in the SSH config, for the suggestions of the connection dialog.

use std::path::{Path, PathBuf};

const CONFIG_FILE: &str = "config";
/// The same limit as in OpenSSH. A file can include itself.
const MAX_INCLUDE_DEPTH: usize = 16;

#[tauri::command]
pub fn ssh_hosts() -> Vec<String> {
    let Some(home) = std::env::var_os("HOME") else {
        return Vec::new();
    };
    hosts_of_home(Path::new(&home))
}

fn hosts_of_home(home: &Path) -> Vec<String> {
    let mut hosts = Vec::new();
    read_config(&home.join(".ssh").join(CONFIG_FILE), home, 0, &mut hosts);
    hosts
}

fn read_config(path: &Path, home: &Path, depth: usize, hosts: &mut Vec<String>) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    for (keyword, values) in text.lines().filter_map(config_line) {
        if keyword.eq_ignore_ascii_case("host") {
            add_names(values, hosts);
        } else if keyword.eq_ignore_ascii_case("include") && depth < MAX_INCLUDE_DEPTH {
            for file in values.flat_map(|pattern| included_files(pattern, home)) {
                read_config(&file, home, depth + 1, hosts);
            }
        }
    }
}

fn config_line(line: &str) -> Option<(&str, impl Iterator<Item = &str>)> {
    let is_separator = |c: char| c.is_whitespace() || c == '=';
    let (keyword, rest) = line.trim().split_once(is_separator)?;
    let values = rest.split('#').next().unwrap_or_default();
    let names = values.split(is_separator).map(|value| value.trim_matches('"'));
    Some((keyword, names.filter(|name| !name.is_empty())))
}

fn included_files(pattern: &str, home: &Path) -> impl Iterator<Item = PathBuf> {
    let path = match pattern.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None => home.join(".ssh").join(pattern),
    };
    glob::glob(&path.to_string_lossy()).into_iter().flatten().flatten()
}

fn add_names<'a>(names: impl Iterator<Item = &'a str>, hosts: &mut Vec<String>) {
    for name in names.filter(|name| !name.contains(['*', '?', '!'])) {
        if !hosts.iter().any(|host| host == name) {
            hosts.push(name.to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hosts(files: &[(&str, &str)]) -> Vec<String> {
        let home = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = home.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        hosts_of_home(home.path())
    }

    #[test]
    fn accepts_any_keyword_case_and_the_equals_form() {
        let config = "host alpha\nHost=beta\n  HOST gamma delta*\nHostName ignored.example\n";
        assert_eq!(hosts(&[(".ssh/config", config)]), ["alpha", "beta", "gamma"]);
    }

    #[test]
    fn ignores_a_comment_after_the_names() {
        assert_eq!(hosts(&[(".ssh/config", "Host prod # main box\n")]), ["prod"]);
    }

    #[test]
    fn a_name_in_quotes_has_no_quotes_in_the_list() {
        assert_eq!(hosts(&[(".ssh/config", "Host \"prod\" test\n")]), ["prod", "test"]);
    }

    #[test]
    fn reads_the_hosts_of_included_files() {
        let files = [
            (".ssh/config", "Include config.d/* ~/.tool/ssh\nHost own\nInclude missing\n"),
            (".ssh/config.d/a", "Host first\n"),
            (".ssh/config.d/b", "Host second own\nInclude \"nested\"\n"),
            (".ssh/nested", "Host third\n"),
            (".tool/ssh", "Host tool\n"),
        ];
        assert_eq!(hosts(&files), ["first", "second", "own", "third", "tool"]);
    }

    #[test]
    fn stops_at_a_file_that_includes_itself() {
        assert_eq!(hosts(&[(".ssh/config", "Include config\nHost own\n")]), ["own"]);
    }
}
