//! The files of the language servers in the data folder of the app.

use serde::Deserialize;
use std::path::{Path, PathBuf};
use tokio::process::Command;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServerKind {
    Python,
    Scala,
}

impl ServerKind {
    pub(super) fn folder(self) -> &'static str {
        match self {
            ServerKind::Python => "python",
            ServerKind::Scala => "scala",
        }
    }
}

pub struct Layout {
    pub(super) root: PathBuf,
    workspace_root: PathBuf,
    spark: String,
}

impl Layout {
    pub fn new(app_data_dir: &Path, cache_dir: &Path, spark_version: &str) -> Result<Self, String> {
        Ok(Self {
            root: app_data_dir.join("lsp"),
            // Scala CLI loses the build target in paths with spaces, such as Application Support.
            workspace_root: cache_dir.join("lsp"),
            spark: spark_folder(spark_version)?,
        })
    }

    pub(super) fn bin(&self) -> PathBuf {
        self.root.join("bin")
    }
    pub(super) fn uv(&self) -> PathBuf {
        self.bin().join("uv")
    }
    pub(super) fn coursier(&self) -> PathBuf {
        self.bin().join("cs")
    }
    pub(super) fn scala_cli(&self) -> PathBuf {
        self.bin().join("scala-cli")
    }
    pub(super) fn venv(&self) -> PathBuf {
        self.root.join("python").join(&self.spark).join("venv")
    }
    pub(super) fn python(&self) -> PathBuf {
        self.venv().join("bin/python")
    }
    pub(super) fn python_server(&self) -> PathBuf {
        self.venv().join("bin/basedpyright-langserver")
    }
    pub(super) fn metals(&self) -> PathBuf {
        self.root.join("scala/metals")
    }
    pub(super) fn java_home_file(&self) -> PathBuf {
        self.root.join("scala/java-home")
    }
    pub(super) fn workspace(&self, kind: ServerKind) -> PathBuf {
        self.workspace_root.join(&self.spark).join(kind.folder())
    }

    pub(super) fn java_home(&self) -> Option<PathBuf> {
        let home = std::fs::read_to_string(self.java_home_file()).ok()?;
        let home = PathBuf::from(home.trim());
        home.join("bin/java").exists().then_some(home)
    }

    pub(super) fn install_marker(&self, kind: ServerKind) -> PathBuf {
        let root = self.root.join(kind.folder());
        match kind {
            ServerKind::Python => root.join(&self.spark),
            ServerKind::Scala => root,
        }
        .join(".installing")
    }

    pub(super) fn is_installed(&self, kind: ServerKind) -> bool {
        if self.install_marker(kind).exists() {
            return false;
        }
        match kind {
            ServerKind::Python => self.python_server().is_file() && self.python().is_file(),
            ServerKind::Scala => {
                self.metals().exists() && self.scala_cli().exists() && self.java_home().is_some()
            }
        }
    }

    pub(super) fn server_command(&self, kind: ServerKind) -> Result<Command, String> {
        if !self.is_installed(kind) {
            return Err(format!(
                "The {} language server is not installed",
                kind.folder()
            ));
        }
        let workspace = self.workspace(kind);
        std::fs::create_dir_all(&workspace).map_err(|e| e.to_string())?;
        let mut command = match kind {
            ServerKind::Python => {
                let mut command = Command::new(self.python_server());
                command.arg("--stdio");
                command
            }
            ServerKind::Scala => {
                let java_home = self.java_home().ok_or("The JDK for Metals is not found")?;
                let mut command = Command::new(self.metals());
                // Metals takes `scala-cli` from the PATH. Without it, Metals downloads a JVM version on each start.
                command.env("PATH", path_with(&[java_home.join("bin"), self.bin()]));
                command.env("JAVA_HOME", java_home);
                command
            }
        };
        command.current_dir(workspace);
        Ok(command)
    }
}

fn path_with(first: &[PathBuf]) -> std::ffi::OsString {
    let rest = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs = first.to_vec();
    dirs.extend(std::env::split_paths(&rest));
    std::env::join_paths(dirs).unwrap_or(rest)
}

fn spark_folder(version: &str) -> Result<String, String> {
    let parts: Vec<_> = version.split('.').collect();
    if parts.len() != 3
        || !matches!(parts[0], "3" | "4")
        || parts
            .iter()
            .any(|n| n.is_empty() || !n.bytes().all(|c| c.is_ascii_digit()))
    {
        return Err("Expected a Spark 3 or 4 release number".into());
    }
    // Keep the environment installed before version selection was available.
    Ok(if version == "4.3.0" {
        String::new()
    } else {
        format!("spark-{version}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spark_releases_have_separate_workspaces_and_python_packages() {
        let layout = |version| Layout::new(Path::new("app"), Path::new("cache"), version);
        let (first, second) = (layout("4.3.0").unwrap(), layout("3.5.5").unwrap());
        assert_ne!(first.venv(), second.venv());
        assert_ne!(
            first.workspace(ServerKind::Scala),
            second.workspace(ServerKind::Scala)
        );
        assert!(layout("3.5./other").is_err());
    }

    #[test]
    fn interrupted_python_setup_is_not_installed() {
        let dir = std::env::temp_dir().join(format!("cd-lsp-partial-{}", std::process::id()));
        let layout = Layout::new(&dir, &dir, "4.3.0").unwrap();
        std::fs::create_dir_all(layout.python_server().parent().unwrap()).unwrap();
        std::fs::write(layout.python_server(), "").unwrap();
        std::fs::write(layout.python(), "").unwrap();
        assert!(layout.is_installed(ServerKind::Python));
        std::fs::write(layout.root.join("python/.installing"), "").unwrap();
        assert!(!layout.is_installed(ServerKind::Python));
    }

    #[test]
    fn a_server_that_is_not_installed_does_not_start() {
        let dir = std::env::temp_dir().join(format!("cd-lsp-test-{}", std::process::id()));
        let layout = Layout::new(&dir, &dir, "4.3.0").unwrap();
        assert!(!layout.is_installed(ServerKind::Python));
        let error = layout.server_command(ServerKind::Scala).err().unwrap();
        assert!(error.contains("not installed"), "{error}");
    }
}
