//! Runs language servers as child processes and moves LSP messages between them and the frontend.
//! The servers live in the data folder of the app. The app installs them on request.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::Manager;
use tokio::io::{
    AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::Mutex;

use crate::sidecar::for_each_line;

const CONTENT_LENGTH_HEADER: &str = "content-length:";
const MAX_FRAME_BYTES: usize = 256 * 1024 * 1024;
const SERVER_EXIT_NOTIFICATION: &str = r#"{"jsonrpc":"2.0","method":"$/serverExit","params":{}}"#;
const SHUTDOWN_REQUEST: &str =
    r#"{"jsonrpc":"2.0","id":"central-data-shutdown","method":"shutdown"}"#;
const EXIT_NOTIFICATION: &str = r#"{"jsonrpc":"2.0","method":"exit"}"#;
const SHUTDOWN_WAIT: Duration = Duration::from_secs(2);

const UV_VERSION: &str = "0.13.10";
const COURSIER_VERSION: &str = "2.1.27";
const SCALA_CLI_VERSION: &str = "1.19.0";
const BASEDPYRIGHT_SPEC: &str = "basedpyright==1.40.2";
const METALS_ARTIFACT: &str = "org.scalameta:metals_2.13:1.6.9";
const PYTHON_VERSION: &str = "3.12";
const JVM: &str = "temurin:21";
// The Java options that the Metals documentation gives for the launcher.
const METALS_JAVA_OPTS: [&str; 4] = [
    "-XX:+UseG1GC",
    "-XX:+UseStringDeduplication",
    "-Xss4m",
    "-Xms100m",
];
const ERROR_TAIL_LINES: usize = 12;

#[cfg(target_arch = "aarch64")]
mod release {
    pub const ARCH: &str = "aarch64";
    pub const UV_SHA256: &str = "e419bf07533bdbf48795fc793601c834dd79db57a8c49ce8e25cfe3a8639958d";
    pub const COURSIER_SHA256: &str =
        "468a4c08483d77f8896b33bcf474e303f716ad43a3f7fb9639cc1112fca9dc1f";
    pub const SCALA_CLI_SHA256: &str =
        "992b66a6e33f649f78c9e8b7262f61f951e5b05ff2f8e704d91829b79e80171c";
}
#[cfg(not(target_arch = "aarch64"))]
mod release {
    pub const ARCH: &str = "x86_64";
    pub const UV_SHA256: &str = "153e03197588204c04fc4c81cc4bafbfa4280222a385e4ee36a87aeec0ae63b4";
    pub const COURSIER_SHA256: &str =
        "93ba2bf488a5b5d54fa4d3a3187334420a753fb6c752a54b1586a14a0c55ee6c";
    pub const SCALA_CLI_SHA256: &str =
        "f984bb2c451f6cae9a38a0bb7cba8de5cfa946381d04031045324600b35c83ad";
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServerKind {
    Python,
    Scala,
}

impl ServerKind {
    fn folder(self) -> &'static str {
        match self {
            ServerKind::Python => "python",
            ServerKind::Scala => "scala",
        }
    }
}

/// The files of the language servers in the data folder of the app.
pub struct Layout {
    root: PathBuf,
    workspace_root: PathBuf,
    spark: String,
}

impl Layout {
    pub fn new(app_data_dir: &Path, cache_dir: &Path) -> Self {
        Self {
            root: app_data_dir.join("lsp"),
            // Scala CLI loses the build target in paths with spaces, such as Application Support.
            workspace_root: cache_dir.join("lsp"),
            spark: String::new(),
        }
    }

    fn bin(&self) -> PathBuf {
        self.root.join("bin")
    }
    fn uv(&self) -> PathBuf {
        self.bin().join("uv")
    }
    fn coursier(&self) -> PathBuf {
        self.bin().join("cs")
    }
    fn scala_cli(&self) -> PathBuf {
        self.bin().join("scala-cli")
    }
    fn venv(&self) -> PathBuf {
        self.root.join("python").join(&self.spark).join("venv")
    }
    fn python(&self) -> PathBuf {
        self.venv().join("bin/python")
    }
    fn python_server(&self) -> PathBuf {
        self.venv().join("bin/basedpyright-langserver")
    }
    fn metals(&self) -> PathBuf {
        self.root.join("scala/metals")
    }
    fn java_home_file(&self) -> PathBuf {
        self.root.join("scala/java-home")
    }
    fn workspace(&self, kind: ServerKind) -> PathBuf {
        self.workspace_root.join(&self.spark).join(kind.folder())
    }

    fn java_home(&self) -> Option<PathBuf> {
        let home = std::fs::read_to_string(self.java_home_file()).ok()?;
        let home = PathBuf::from(home.trim());
        home.join("bin/java").exists().then_some(home)
    }

    fn install_marker(&self, kind: ServerKind) -> PathBuf {
        let root = self.root.join(kind.folder());
        match kind {
            ServerKind::Python => root.join(&self.spark),
            ServerKind::Scala => root,
        }
        .join(".installing")
    }

    fn is_installed(&self, kind: ServerKind) -> bool {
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

    fn server_command(&self, kind: ServerKind) -> Result<Command, String> {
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

pub async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    message: &str,
) -> std::io::Result<()> {
    let header = format!("Content-Length: {}\r\n\r\n", message.len());
    writer.write_all(header.as_bytes()).await?;
    writer.write_all(message.as_bytes()).await?;
    writer.flush().await
}

/// Reads one LSP message. Returns `None` at the end of the stream.
pub async fn read_frame<R: AsyncBufRead + Unpin>(
    reader: &mut R,
) -> std::io::Result<Option<String>> {
    let mut length: Option<usize> = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).await? == 0 {
            return Ok(None);
        }
        let line = line.trim();
        if line.is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if let Some(value) = lower.strip_prefix(CONTENT_LENGTH_HEADER) {
            length = value.trim().parse().ok();
        }
    }
    let length = length.ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "LSP frame without Content-Length",
        )
    })?;
    if length > MAX_FRAME_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("LSP frame of {length} bytes is too large"),
        ));
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).await?;
    String::from_utf8(body)
        .map(Some)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}

pub struct LspServer {
    child: Arc<Mutex<Child>>,
    stdin: Mutex<ChildStdin>,
}

impl LspServer {
    /// Starts the process. `on_message` gets each message of the server, and the exit notification at the end.
    pub fn spawn(
        mut command: Command,
        on_message: impl Fn(String) + Send + 'static,
    ) -> Result<Self, String> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("Cannot start the language server: {e}"))?;
        let stdin = child.stdin.take().ok_or("no language server stdin")?;
        let stdout = child.stdout.take().ok_or("no language server stdout")?;
        if let Some(stderr) = child.stderr.take() {
            tokio::spawn(for_each_line(stderr, |line| log::debug!("lsp: {line}")));
        }
        let child = Arc::new(Mutex::new(child));
        // A strong reference would keep the process alive after the drop of the server.
        let process = Arc::downgrade(&child);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            loop {
                match read_frame(&mut reader).await {
                    Ok(Some(message)) => on_message(message),
                    Ok(None) => break,
                    Err(e) => {
                        log::warn!("cannot read the messages of the language server: {e}");
                        break;
                    }
                }
            }
            // The frontend starts a new server after the exit notification and does not stop this one.
            if let Some(child) = process.upgrade() {
                let _ = child.lock().await.kill().await;
            }
            on_message(SERVER_EXIT_NOTIFICATION.to_string());
        });
        Ok(Self {
            child,
            stdin: Mutex::new(stdin),
        })
    }

    pub async fn send(&self, message: &str) -> Result<(), String> {
        write_frame(&mut *self.stdin.lock().await, message)
            .await
            .map_err(|e| format!("The language server does not accept messages: {e}"))
    }

    /// Asks the server to stop, so that it can stop its own child processes. Kills it if it does not.
    pub async fn stop(&self) {
        let stopped = tokio::time::timeout(SHUTDOWN_WAIT, self.request_exit()).await;
        if matches!(stopped, Ok(Ok(()))) {
            return;
        }
        let _ = self.child.lock().await.kill().await;
    }

    async fn request_exit(&self) -> Result<(), String> {
        self.send(SHUTDOWN_REQUEST).await?;
        self.send(EXIT_NOTIFICATION).await?;
        self.child.lock().await.wait().await.map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[derive(Default)]
pub struct LspState {
    servers: Mutex<HashMap<u32, Arc<LspServer>>>,
    next_id: AtomicU32,
}

impl LspState {
    pub fn stop_all(&self) {
        let servers: Vec<_> = self.servers.blocking_lock().drain().collect();
        tauri::async_runtime::block_on(async {
            let mut stops = tokio::task::JoinSet::new();
            for (_, server) in servers {
                stops.spawn(async move { server.stop().await });
            }
            while stops.join_next().await.is_some() {}
        });
    }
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

fn layout(app: &tauri::AppHandle, version: &str) -> Result<Layout, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let mut layout = Layout::new(&dir, &cache);
    layout.spark = spark_folder(version)?;
    Ok(layout)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspStatus {
    installed: bool,
    workspace: String,
    python_path: Option<String>,
}

#[tauri::command]
pub fn lsp_status(
    app: tauri::AppHandle,
    kind: ServerKind,
    version: String,
) -> Result<LspStatus, String> {
    let layout = layout(&app, &version)?;
    Ok(LspStatus {
        installed: layout.is_installed(kind),
        workspace: url::Url::from_file_path(layout.workspace(kind))
            .map_err(|_| "Invalid language server workspace")?
            .to_string(),
        python_path: (kind == ServerKind::Python)
            .then(|| layout.python().to_string_lossy().into_owned()),
    })
}

#[tauri::command]
pub async fn lsp_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, LspState>,
    kind: ServerKind,
    version: String,
    on_message: Channel<String>,
) -> Result<u32, String> {
    let layout = layout(&app, &version)?;
    let command = layout.server_command(kind)?;
    let workspace = layout.workspace(kind);
    if kind == ServerKind::Scala && !workspace.join(".bsp/scala-cli.json").exists() {
        // Metals needs a build target before it can analyse a new notebook.
        run_step(
            Command::new(layout.scala_cli())
                .current_dir(workspace)
                .env("JAVA_HOME", layout.java_home().ok_or("Missing Metals JDK")?)
                .args(["setup-ide", "."]),
            &|line| log::debug!("scala-cli: {line}"),
        )
        .await?;
    }
    let server = LspServer::spawn(command, move |message| {
        if let Err(e) = on_message.send(message) {
            log::warn!("cannot forward a language server message: {e}");
        }
    })?;
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    state.servers.lock().await.insert(id, Arc::new(server));
    Ok(id)
}

#[tauri::command]
pub async fn lsp_send(
    state: tauri::State<'_, LspState>,
    id: u32,
    message: String,
) -> Result<(), String> {
    let server = state.servers.lock().await.get(&id).cloned();
    server
        .ok_or("The language server is not running")?
        .send(&message)
        .await
}

#[tauri::command]
pub async fn lsp_stop(state: tauri::State<'_, LspState>, id: u32) -> Result<(), String> {
    // A separate `let` releases the map lock before the stop.
    let server = state.servers.lock().await.remove(&id);
    if let Some(server) = server {
        server.stop().await;
    }
    Ok(())
}

/// A file of the workspace. Metals compiles the file on the disk, not the text of the editor.
#[tauri::command]
pub async fn lsp_write_file(
    app: tauri::AppHandle,
    kind: ServerKind,
    version: String,
    name: String,
    text: String,
) -> Result<String, String> {
    if !is_plain_file_name(&name) {
        return Err(format!("Not a valid file name: {name}"));
    }
    let workspace = layout(&app, &version)?.workspace(kind);
    tokio::fs::create_dir_all(&workspace)
        .await
        .map_err(|e| e.to_string())?;
    let path = workspace.join(name);
    tokio::fs::write(&path, text)
        .await
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn is_plain_file_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// A requirement such as `pyspark==3.5.10`. An option such as `--index-url` is not a requirement.
fn is_package_spec(spec: &str) -> bool {
    let name_end = spec
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')))
        .unwrap_or(spec.len());
    let (name, version) = spec.split_at(name_end);
    let name_ok = name.starts_with(|c: char| c.is_ascii_alphanumeric());
    let version_ok = version.is_empty()
        || ["==", ">=", "<=", "~="].iter().any(|op| {
            version.strip_prefix(op).is_some_and(|v| {
                !v.is_empty()
                    && v.chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '*' | '+' | '!'))
            })
        });
    name_ok && version_ok
}

async fn run_step(
    command: &mut Command,
    progress: &(impl Fn(String) + Sync),
) -> Result<String, String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cannot start {:?}: {e}", command.as_std().get_program()))?;
    let mut stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    let read_stdout = async {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text).await;
        text
    };
    let read_stderr = async {
        let mut tail = std::collections::VecDeque::new();
        for_each_line(stderr, |line| {
            progress(line.clone());
            tail.push_back(line);
            if tail.len() > ERROR_TAIL_LINES {
                tail.pop_front();
            }
        })
        .await;
        tail
    };
    let (text, tail) = tokio::join!(read_stdout, read_stderr);
    let status = child.wait().await.map_err(|e| e.to_string())?;
    if status.success() {
        return Ok(text);
    }
    let detail: Vec<String> = tail.into_iter().collect();
    Err(format!(
        "{:?} failed ({status}): {}",
        command.as_std().get_program(),
        detail.join("\n")
    ))
}

fn sha256_matches(shasum_output: &str, expected: &str) -> bool {
    shasum_output.split_whitespace().next() == Some(expected)
}

/// Downloads a release file and stops when its SHA-256 is not the pinned value.
async fn download_verified(
    url: &str,
    sha256: &str,
    dest: &Path,
    progress: &(impl Fn(String) + Sync),
) -> Result<(), String> {
    progress(format!("Downloading {url}"));
    run_step(
        Command::new("/usr/bin/curl")
            .args(["-fsSL", "-o"])
            .arg(dest)
            .arg(url),
        progress,
    )
    .await?;
    let sum = run_step(
        Command::new("/usr/bin/shasum")
            .args(["-a", "256"])
            .arg(dest),
        progress,
    )
    .await?;
    if sha256_matches(&sum, sha256) {
        return Ok(());
    }
    let _ = tokio::fs::remove_file(dest).await;
    Err(format!("The checksum of {url} is not the expected value"))
}

async fn ensure_uv(layout: &Layout, progress: &(impl Fn(String) + Sync)) -> Result<(), String> {
    if layout.uv().exists() {
        return Ok(());
    }
    let archive = layout.bin().join("uv.tar.gz");
    let url = format!(
        "https://github.com/astral-sh/uv/releases/download/{UV_VERSION}/uv-{}-apple-darwin.tar.gz",
        release::ARCH
    );
    download_verified(&url, release::UV_SHA256, &archive, progress).await?;
    run_step(
        Command::new("/usr/bin/tar")
            .arg("-xzf")
            .arg(&archive)
            .args(["--strip-components", "1", "-C"])
            .arg(layout.bin()),
        progress,
    )
    .await?;
    let _ = tokio::fs::remove_file(archive).await;
    Ok(())
}

/// Downloads a release file that is one gzip-compressed program.
async fn ensure_gzip_binary(
    program: &Path,
    url: &str,
    sha256: &str,
    progress: &(impl Fn(String) + Sync),
) -> Result<(), String> {
    if program.exists() {
        return Ok(());
    }
    let archive = program.with_extension("gz");
    download_verified(url, sha256, &archive, progress).await?;
    run_step(
        Command::new("/usr/bin/gunzip").arg("-f").arg(&archive),
        progress,
    )
    .await?;
    run_step(Command::new("/bin/chmod").arg("+x").arg(program), progress).await?;
    Ok(())
}

async fn install_python(
    layout: &Layout,
    packages: &[String],
    progress: &(impl Fn(String) + Sync),
) -> Result<(), String> {
    if let Some(bad) = packages.iter().find(|p| !is_package_spec(p)) {
        return Err(format!("Not a valid Python package: {bad}"));
    }
    ensure_uv(layout, progress).await?;
    let interpreters = layout.root.join("python/interpreters");
    progress(format!("Creating the Python {PYTHON_VERSION} environment"));
    run_step(
        Command::new(layout.uv())
            .env("UV_PYTHON_INSTALL_DIR", &interpreters)
            .args(["venv", "--allow-existing", "--python", PYTHON_VERSION])
            .arg(layout.venv()),
        progress,
    )
    .await?;
    progress("Installing basedpyright and the Python packages".to_string());
    run_step(
        Command::new(layout.uv())
            .args(["pip", "install", "--python"])
            .arg(layout.python())
            .arg(BASEDPYRIGHT_SPEC)
            .args(packages),
        progress,
    )
    .await?;
    Ok(())
}

async fn install_scala(layout: &Layout, progress: &(impl Fn(String) + Sync)) -> Result<(), String> {
    let coursier_url = format!(
        "https://github.com/coursier/coursier/releases/download/v{COURSIER_VERSION}/cs-{}-apple-darwin.gz",
        release::ARCH
    );
    ensure_gzip_binary(
        &layout.coursier(),
        &coursier_url,
        release::COURSIER_SHA256,
        progress,
    )
    .await?;
    let scala_cli_url = format!(
        "https://github.com/VirtusLab/scala-cli/releases/download/v{SCALA_CLI_VERSION}/scala-cli-{}-apple-darwin.gz",
        release::ARCH
    );
    ensure_gzip_binary(
        &layout.scala_cli(),
        &scala_cli_url,
        release::SCALA_CLI_SHA256,
        progress,
    )
    .await?;
    progress(format!("Getting the JDK {JVM} for Metals"));
    let java_home = run_step(
        Command::new(layout.coursier()).args(["java-home", "--jvm", JVM]),
        progress,
    )
    .await?;
    tokio::fs::write(layout.java_home_file(), java_home.trim())
        .await
        .map_err(|e| e.to_string())?;
    progress(format!("Installing {METALS_ARTIFACT}"));
    let mut bootstrap = Command::new(layout.coursier());
    bootstrap.arg("bootstrap");
    for opt in METALS_JAVA_OPTS {
        bootstrap.args(["--java-opt", opt]);
    }
    bootstrap
        .arg(METALS_ARTIFACT)
        .arg("-o")
        .arg(layout.metals())
        .arg("-f");
    run_step(&mut bootstrap, progress).await?;
    Ok(())
}

#[tauri::command]
pub async fn lsp_install(
    app: tauri::AppHandle,
    kind: ServerKind,
    version: String,
    packages: Vec<String>,
    on_progress: Channel<String>,
) -> Result<(), String> {
    let layout = layout(&app, &version)?;
    for dir in [
        layout.bin(),
        layout.root.join(kind.folder()).join(&layout.spark),
    ] {
        tokio::fs::create_dir_all(dir)
            .await
            .map_err(|e| e.to_string())?;
    }
    let progress = move |line: String| {
        let _ = on_progress.send(line);
    };
    let marker = layout.install_marker(kind);
    tokio::fs::write(&marker, b"").await.map_err(|e| e.to_string())?;
    match kind {
        ServerKind::Python => install_python(&layout, &packages, &progress).await,
        ServerKind::Scala => install_scala(&layout, &progress).await,
    }?;
    tokio::fs::remove_file(marker).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_frame_carries_its_length_in_bytes_and_reads_back() {
        let message = r#"{"text":"số liệu"}"#;
        let mut wire = Vec::new();
        write_frame(&mut wire, message).await.unwrap();
        let header = format!("Content-Length: {}\r\n\r\n", message.len());
        assert!(wire.starts_with(header.as_bytes()));
        assert!(message.len() > message.chars().count());

        let mut reader = BufReader::new(wire.as_slice());
        assert_eq!(
            read_frame(&mut reader).await.unwrap().as_deref(),
            Some(message)
        );
        assert_eq!(read_frame(&mut reader).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_frame_with_more_headers_and_a_second_frame_read_in_order() {
        let wire = b"Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: 2\r\n\r\n{}Content-Length: 4\r\n\r\nnull";
        let mut reader = BufReader::new(wire.as_slice());
        assert_eq!(
            read_frame(&mut reader).await.unwrap().as_deref(),
            Some("{}")
        );
        assert_eq!(
            read_frame(&mut reader).await.unwrap().as_deref(),
            Some("null")
        );
    }

    #[tokio::test]
    async fn a_server_gets_the_messages_and_its_answers_and_its_exit_come_back() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        // `cat` sends each frame back, as a server that answers.
        let server = LspServer::spawn(Command::new("/bin/cat"), move |message| {
            let _ = tx.send(message);
        })
        .unwrap();
        server.send(r#"{"id":1}"#).await.unwrap();
        assert_eq!(rx.recv().await.unwrap(), r#"{"id":1}"#);

        server.stop().await;
        let mut last = String::new();
        while let Some(message) = rx.recv().await {
            last = message;
        }
        assert_eq!(last, SERVER_EXIT_NOTIFICATION);
    }

    #[tokio::test]
    async fn a_frame_with_an_impossible_length_is_an_error() {
        for length in [u64::MAX, 1 << 40] {
            let wire = format!("Content-Length: {length}\r\n\r\n{{}}");
            assert!(read_frame(&mut BufReader::new(wire.as_bytes())).await.is_err());
        }
    }

    #[tokio::test]
    async fn a_server_that_breaks_the_protocol_does_not_keep_running() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let mut command = Command::new("/bin/sh");
        command.args(["-c", r"printf 'X-Header: 1\r\n\r\n'; exec sleep 30"]);
        let server = LspServer::spawn(command, move |message| {
            let _ = tx.send(message);
        })
        .unwrap();
        assert_eq!(rx.recv().await.unwrap(), SERVER_EXIT_NOTIFICATION);
        let exited = server.child.lock().await.try_wait().unwrap();
        assert!(exited.is_some(), "the app reported the exit of a server that still runs");
    }

    #[tokio::test]
    async fn a_step_reports_the_error_lines_after_a_line_that_is_not_utf8() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", r"printf 'bad \377 byte\nthe reason\n' >&2; exit 1"]);
        let error = run_step(&mut command, &|_| {}).await.unwrap_err();
        assert!(error.contains("the reason"), "{error}");
    }

    #[tokio::test]
    async fn a_server_that_does_not_read_its_input_still_stops() {
        let mut command = Command::new("/bin/sleep");
        command.arg("30");
        let server = Arc::new(LspServer::spawn(command, |_| {}).unwrap());
        let sender = server.clone();
        // The message is larger than the pipe, so the send does not end.
        let blocked = tokio::spawn(async move { sender.send(&"x".repeat(1 << 20)).await });
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        let stopped = tokio::time::timeout(std::time::Duration::from_secs(10), server.stop()).await;
        blocked.abort();
        assert!(stopped.is_ok(), "stop waits for the blocked send");
    }

    #[test]
    fn a_package_spec_is_a_name_with_an_optional_version() {
        for good in [
            "pyspark",
            "pyspark==3.5.10",
            "pyspark-client>=4.0",
            "delta_spark~=3.2.0",
        ] {
            assert!(is_package_spec(good), "{good}");
        }
        for bad in [
            "",
            "--index-url",
            "-e.",
            "pyspark==",
            "pyspark ; rm",
            "git+https://x/y",
            "a==1 --pre",
        ] {
            assert!(!is_package_spec(bad), "{bad}");
        }
    }

    #[test]
    fn a_workspace_file_name_has_no_path() {
        assert!(is_plain_file_name("note-2N9M2K968.sc"));
        for bad in ["", "../x.sc", "a/b.sc", ".hidden", "a b.sc"] {
            assert!(!is_plain_file_name(bad), "{bad}");
        }
    }

    #[test]
    fn spark_releases_have_separate_workspaces_and_python_packages() {
        let mut layout = Layout::new(Path::new("app"), Path::new("cache"));
        layout.spark = spark_folder("4.3.0").unwrap();
        let previous = (layout.venv(), layout.workspace(ServerKind::Scala));
        layout.spark = spark_folder("3.5.5").unwrap();
        assert_ne!(layout.venv(), previous.0);
        assert_ne!(layout.workspace(ServerKind::Scala), previous.1);
        assert!(spark_folder("3.5./other").is_err());
    }

    #[test]
    fn interrupted_python_setup_is_not_installed() {
        let dir = std::env::temp_dir().join(format!("cd-lsp-partial-{}", std::process::id()));
        let layout = Layout::new(&dir, &dir);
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
        let layout = Layout::new(&dir, &dir);
        assert!(!layout.is_installed(ServerKind::Python));
        let error = layout.server_command(ServerKind::Scala).err().unwrap();
        assert!(error.contains("not installed"), "{error}");
    }

    #[test]
    fn a_checksum_matches_only_the_pinned_value() {
        let output = "e419bf07  /tmp/uv.tar.gz\n";
        assert!(sha256_matches(output, "e419bf07"));
        assert!(!sha256_matches(output, "153e0319"));
        assert!(!sha256_matches("", "e419bf07"));
    }
}
