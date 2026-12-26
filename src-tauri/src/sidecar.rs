use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{oneshot, Mutex};
use tokio_util::io::SyncIoBridge;

type PendingCalls = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;
pub type NotificationHandler = Arc<dyn Fn(Value) + Send + Sync>;

pub const SIDECAR_EXIT_METHOD: &str = "sidecar.exit";
#[cfg(target_os = "macos")]
const TRANSFER_STOPPED_PREFIX: &str = "-32011:";

#[cfg(target_os = "macos")]
pub fn is_transfer_stopped(error: &str) -> bool {
    error.starts_with(TRANSFER_STOPPED_PREFIX)
}

const SIDECAR_JAR_NAME: &str = "central-data-sidecar-all.jar";
const SIDECAR_JAR_ENV: &str = "CENTRAL_DATA_SIDECAR_JAR";

const JVM_FLAGS: [&str; 3] = [
    "-XX:MaxRAMPercentage=25",
    // A JVM without memory gives unreliable replies. The next call starts a new process.
    "-XX:+ExitOnOutOfMemoryError",
    "-Djava.awt.headless=true",
];

fn certificates_flag(path: &Path) -> std::ffi::OsString {
    let mut flag = std::ffi::OsString::from("-Dcentraldata.certificates=");
    flag.push(path);
    flag
}

const STOP_TIMEOUT: Duration = Duration::from_secs(2);
const STOP_POLL: Duration = Duration::from_millis(20);
const DEFAULT_CALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);
// The time of a transfer depends on the size of the file and on the network. This limit only ends a call that has no end.
const LONG_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);
const TRANSFER_ID_KEY: &str = "transferId";
const TRANSFER_CANCEL_METHOD: &str = "transfer.cancel";
const LONG_METHODS: [&str; 13] = [
    "hdfs.download",
    "hdfs.upload",
    "sftp.download",
    "sftp.upload",
    "sftp.delete",
    "s3.download",
    "s3.upload",
    "s3.rename",
    "s3.deleteFolder",
    "azure.download",
    "azure.upload",
    "azure.rename",
    "azure.deleteFolder",
];
const OPERATION_TIMEOUT_KEY: &str = "timeoutSec";
const MAX_OPERATION_TIMEOUT_SECS: f64 = 24.0 * 60.0 * 60.0;

const SERVICE_STOPPED: &str = "The background service of the app stopped. Try again, and the app starts it again.";
const SERVICE_MISSING: &str = "The app is not complete, because the file of its background service is missing. Install the app again.";

// One call can make more than one request, for example a login and a retry.
// Thus the operation timeout is added to the base limit.
fn call_limit(base: std::time::Duration, method: &str, params: &Value) -> std::time::Duration {
    let base = if LONG_METHODS.contains(&method) {
        LONG_TIMEOUT
    } else {
        base
    };
    let operation_secs = params
        .get(OPERATION_TIMEOUT_KEY)
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
        .clamp(0.0, MAX_OPERATION_TIMEOUT_SECS);
    base.saturating_add(std::time::Duration::from_secs_f64(operation_secs))
}

pub struct SidecarTransport<W> {
    writer: Arc<Mutex<W>>,
    pending: PendingCalls,
    next_id: AtomicU64,
    closed: AtomicBool,
    call_timeout: std::sync::Mutex<std::time::Duration>,
    on_notification: NotificationHandler,
}

impl<W: AsyncWrite + Unpin + Send + 'static> SidecarTransport<W> {
    pub fn new<R>(writer: W, reader: R, on_notification: NotificationHandler) -> Arc<Self>
    where
        R: AsyncRead + Unpin + Send + 'static,
    {
        let pending: PendingCalls = Arc::new(Mutex::new(HashMap::new()));
        let transport = Arc::new(Self {
            writer: Arc::new(Mutex::new(writer)),
            pending: pending.clone(),
            next_id: AtomicU64::new(1),
            closed: AtomicBool::new(false),
            call_timeout: std::sync::Mutex::new(DEFAULT_CALL_TIMEOUT),
            on_notification,
        });
        let spawned = transport.clone();
        tokio::spawn(async move {
            read_responses(reader, spawned).await;
        });
        transport
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Relaxed)
    }

    #[cfg(test)]
    pub fn set_timeout(&self, timeout: std::time::Duration) {
        *self.call_timeout.lock().unwrap() = timeout;
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut pending = self.pending.lock().await;
            if self.is_closed() {
                return Err(SERVICE_STOPPED.to_string());
            }
            pending.insert(id, tx);
        }
        let line = request_line(id, method, &params)?;
        // The write is a task, because a cancelled write leaves a part of a line in the pipe.
        // The rest of that line would then be the start of the next request.
        let write = tokio::spawn(write_request(self.writer.clone(), self.pending.clone(), id, line));
        let reply = async {
            write.await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
            rx.await.map_err(|_| SERVICE_STOPPED.to_string())?
        };
        let timeout = call_limit(*self.call_timeout.lock().unwrap(), method, &params);
        let result = tokio::time::timeout(timeout, reply).await;
        self.pending.lock().await.remove(&id);
        result.unwrap_or_else(|_| {
            self.cancel_transfer(&params);
            Err(format!("The background service of the app did not answer in {} s ({method}).", timeout.as_secs_f64()))
        })
    }

    /// The sidecar continues a transfer after the limit of its call, and then nobody can stop it.
    fn cancel_transfer(&self, params: &Value) {
        let Some(transfer_id) = params.get(TRANSFER_ID_KEY).filter(|id| id.is_string()) else {
            return;
        };
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let Ok(line) = request_line(id, TRANSFER_CANCEL_METHOD, &serde_json::json!({ "id": transfer_id })) else {
            return;
        };
        let writer = self.writer.clone();
        tokio::spawn(async move {
            if let Err(e) = writer.lock().await.write_all(&line).await {
                log::warn!("cannot stop a transfer in the sidecar: {e}");
            }
        });
    }
}

fn request_line(id: u64, method: &str, params: &Value) -> Result<Vec<u8>, String> {
    let request = serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });
    let mut line = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    line.push(b'\n');
    Ok(line)
}

async fn write_request<W: AsyncWrite + Unpin>(
    writer: Arc<Mutex<W>>,
    pending: PendingCalls,
    id: u64,
    line: Vec<u8>,
) -> std::io::Result<()> {
    let mut writer = writer.lock().await;
    // The caller stopped its wait before the pipe was free.
    if !pending.lock().await.contains_key(&id) {
        return Ok(());
    }
    writer.write_all(&line).await
}

const STREAM_THRESHOLD: usize = 256 * 1024;

async fn read_message<R: AsyncRead + Unpin>(
    reader: &mut BufReader<R>,
) -> std::io::Result<Option<serde_json::Result<Value>>> {
    let mut prefix = Vec::new();
    loop {
        let bytes = reader.fill_buf().await?;
        let end = bytes.iter().position(|&byte| byte == b'\n');
        let size = end.unwrap_or(bytes.len());
        prefix.extend_from_slice(&bytes[..size]);
        reader.consume(size + usize::from(end.is_some()));
        if end.is_some() || size == 0 {
            if size == 0 && end.is_none() && prefix.is_empty() {
                return Ok(None);
            }
            return Ok(Some(serde_json::from_slice(&prefix)));
        }
        if prefix.len() >= STREAM_THRESHOLD {
            break;
        }
    }
    // Bound the wire buffer. Drain a malformed frame before reading the next ID.
    let (mut writer, input) = tokio::io::duplex(STREAM_THRESHOLD);
    let decoder = tokio::task::spawn_blocking(move || {
        let stream = std::io::Read::chain(prefix.as_slice(), SyncIoBridge::new(input));
        serde_json::from_reader(std::io::BufReader::new(stream))
    });
    loop {
        let bytes = reader.fill_buf().await?;
        let end = bytes.iter().position(|&byte| byte == b'\n');
        let size = end.unwrap_or(bytes.len());
        let _ = writer.write_all(&bytes[..size]).await;
        reader.consume(size + usize::from(end.is_some()));
        if end.is_some() || size == 0 {
            break;
        }
    }
    drop(writer);
    Ok(Some(decoder.await?))
}

async fn read_responses<R, W>(reader: R, transport: Arc<SidecarTransport<W>>)
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let mut reader = BufReader::new(reader);
    while let Ok(Some(frame)) = read_message(&mut reader).await {
        match frame {
            Ok(msg) => dispatch_message(msg, &transport).await,
            Err(e) => log::warn!("the sidecar sent a frame that is not valid JSON: {e}"),
        }
    }
    {
        let mut pending = transport.pending.lock().await;
        transport.closed.store(true, Ordering::Relaxed);
        for (_, tx) in pending.drain() {
            let _ = tx.send(Err(SERVICE_STOPPED.to_string()));
        }
    }
    // The sessions that the sidecar held are gone. The frontend must know that no more events come.
    (transport.on_notification)(serde_json::json!({ "method": SIDECAR_EXIT_METHOD, "params": {} }));
}

async fn dispatch_message<W>(mut msg: Value, transport: &SidecarTransport<W>) {
    let Some(id) = msg.get("id").and_then(Value::as_u64) else {
        if msg.get("method").is_some_and(Value::is_string) {
            (transport.on_notification)(msg);
        }
        return;
    };
    let Some(tx) = transport.pending.lock().await.remove(&id) else {
        return;
    };
    if let Some(error) = msg.get("error").filter(|e| !e.is_null()) {
        let code = error.get("code").and_then(Value::as_i64).unwrap_or(0);
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("unknown error");
        let _ = tx.send(Err(format!("{code}: {message}")));
        return;
    }
    let _ = tx.send(Ok(msg.get_mut("result").map(Value::take).unwrap_or(Value::Null)));
}

pub fn resolve_java(resources_dir: Option<&PathBuf>) -> PathBuf {
    if let Some(dir) = resources_dir {
        let bundled = dir.join("sidecar/jre/bin/java");
        if bundled.exists() {
            return bundled;
        }
    }
    if let Ok(java_home) = std::env::var("JAVA_HOME") {
        let java = PathBuf::from(java_home).join("bin/java");
        if java.exists() {
            return java;
        }
    }
    PathBuf::from("java")
}

// A dev build takes the jar that Gradle built last. The bundled copy changes only when
// `npm run sidecar:dist` runs, so it can be older than the source.
fn jar_candidates(resources_dir: Option<&PathBuf>, dev_build: bool) -> Vec<PathBuf> {
    let bundled = resources_dir.map(|dir| dir.join("sidecar").join(SIDECAR_JAR_NAME));
    if !dev_build {
        return bundled.into_iter().collect();
    }
    let gradle = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../sidecar/build/libs")
        .join(SIDECAR_JAR_NAME);
    std::iter::once(gradle).chain(bundled).collect()
}

pub fn resolve_jar(resources_dir: Option<&PathBuf>) -> Option<PathBuf> {
    if let Ok(jar) = std::env::var(SIDECAR_JAR_ENV) {
        return Some(PathBuf::from(jar));
    }
    jar_candidates(resources_dir, cfg!(debug_assertions))
        .into_iter()
        .find(|jar| jar.exists())
}

pub struct SidecarClient {
    transport: Arc<SidecarTransport<tokio::process::ChildStdin>>,
    child: Mutex<Child>,
}

impl SidecarClient {
    pub fn spawn(
        resources_dir: Option<&PathBuf>,
        certificates: Option<&Path>,
        on_notification: NotificationHandler,
    ) -> Result<Self, String> {
        let java = resolve_java(resources_dir);
        let jar = resolve_jar(resources_dir).ok_or(SERVICE_MISSING)?;
        let mut child = Command::new(java)
            .args(JVM_FLAGS)
            .args(certificates.map(certificates_flag))
            .arg("-jar")
            .arg(jar)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let stdin = child.stdin.take().ok_or("no sidecar stdin")?;
        let stdout = child.stdout.take().ok_or("no sidecar stdout")?;
        let stderr = child.stderr.take();
        if let Some(stderr) = stderr {
            tokio::spawn(forward_stderr(stderr));
        }
        Ok(Self {
            transport: SidecarTransport::new(stdin, stdout, on_notification),
            child: Mutex::new(child),
        })
    }

    pub fn is_closed(&self) -> bool {
        self.transport.is_closed()
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.transport.call(method, params).await
    }

    /// Lets the process delete the partial files of its downloads before it ends.
    pub fn stop(&self) {
        stop_child(&mut self.child.blocking_lock());
    }
}

fn stop_child(child: &mut Child) {
    let Some(pid) = child.id() else {
        return;
    };
    // SAFETY: the child is not reaped yet, so its process ID is not in use by another process.
    unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
    let deadline = Instant::now() + STOP_TIMEOUT;
    while Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(STOP_POLL);
    }
    let _ = child.start_kill();
}

async fn forward_stderr(stderr: tokio::process::ChildStderr) {
    for_each_line(stderr, |line| log::warn!("sidecar: {line}")).await;
}

/// Reads to the end of the stream. A reader that stops at a line that is not UTF-8 closes the pipe,
/// and the process then fails when it writes the next line.
pub async fn for_each_line(stream: impl AsyncRead + Unpin, mut handle: impl FnMut(String)) {
    let mut reader = BufReader::new(stream);
    let mut line = Vec::new();
    while matches!(reader.read_until(b'\n', &mut line).await, Ok(size) if size > 0) {
        handle(String::from_utf8_lossy(&line).trim_end_matches(['\n', '\r']).to_string());
        line.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::DuplexStream;

    #[tokio::test]
    async fn a_stop_lets_the_process_clean_up_and_ends_one_that_does_not_answer() {
        let dir = tempfile::tempdir().unwrap();
        let script = |on_term: &str| {
            let ready = dir.path().join("ready");
            let _ = std::fs::remove_file(&ready);
            let child = Command::new("sh")
                .args(["-c", &format!("trap '{on_term}' TERM; touch ready; while :; do sleep 0.05; done")])
                .current_dir(dir.path())
                .spawn()
                .unwrap();
            while !ready.exists() {
                std::thread::sleep(Duration::from_millis(5));
            }
            child
        };
        let mut polite = script("touch cleaned; exit 0");
        stop_child(&mut polite);
        assert!(dir.path().join("cleaned").exists());
        let mut deaf = script("");
        stop_child(&mut deaf);
        assert!(!deaf.wait().await.unwrap().success());
    }

    type Transport = Arc<SidecarTransport<DuplexStream>>;

    fn transport_pair() -> (Transport, DuplexStream, DuplexStream) {
        transport_pair_with(Arc::new(|_| {}))
    }

    fn transport_pair_with(
        on_notification: NotificationHandler,
    ) -> (Transport, DuplexStream, DuplexStream) {
        let (client_writer, server_reader) = tokio::io::duplex(4096);
        let (server_writer, client_reader) = tokio::io::duplex(4096);
        (
            SidecarTransport::new(client_writer, client_reader, on_notification),
            server_reader,
            server_writer,
        )
    }

    #[tokio::test]
    async fn a_message_with_a_method_and_no_id_goes_to_the_notification_handler() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (_transport, server_reader, mut server_writer) =
            transport_pair_with(Arc::new(move |msg| {
                let _ = tx.send(msg);
            }));
        server_writer
            .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"zeppelin.live.event\",\"params\":{\"op\":\"PROGRESS\"}}\n")
            .await
            .unwrap();
        let event = rx.recv().await.unwrap();
        assert_eq!(event["method"], "zeppelin.live.event");
        assert_eq!(event["params"]["op"], "PROGRESS");

        drop(server_writer);
        drop(server_reader);
        let exit = rx.recv().await.unwrap();
        assert_eq!(exit["method"], SIDECAR_EXIT_METHOD);
    }

    #[test]
    fn a_dev_build_prefers_the_gradle_jar_and_a_release_build_uses_only_the_bundled_jar() {
        let resources = PathBuf::from("/app/Resources");
        let bundled = resources.join("sidecar").join(SIDECAR_JAR_NAME);
        let dev = jar_candidates(Some(&resources), true);
        assert!(dev[0].ends_with(format!("sidecar/build/libs/{SIDECAR_JAR_NAME}")));
        assert_eq!(dev[1], bundled);
        assert_eq!(jar_candidates(Some(&resources), false), vec![bundled]);
    }

    #[tokio::test]
    async fn a_frame_that_is_not_json_is_an_error_and_the_next_frame_is_read() {
        let wire = b"Terminating due to java.lang.OutOfMemoryError\n{\"id\":1}\n";
        let mut reader = BufReader::new(wire.as_slice());
        assert!(read_message(&mut reader).await.unwrap().unwrap().is_err());
        assert_eq!(read_message(&mut reader).await.unwrap().unwrap().unwrap(), json!({"id": 1}));
        assert!(read_message(&mut reader).await.unwrap().is_none());
    }

    // The first process exits during a call, as a JVM without memory does. The second one replies.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_new_process_answers_after_the_sidecar_exits() {
        use std::os::unix::fs::PermissionsExt;
        let resources = tempfile::tempdir().unwrap();
        let bin = resources.path().join("sidecar/jre/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(resources.path().join("sidecar").join(SIDECAR_JAR_NAME), "").unwrap();
        let java = bin.join("java");
        let script = r#"#!/bin/sh
read -r request
[ -e "$0.exited" ] || { touch "$0.exited"; exit 3; }
echo '{"id":1,"result":"pong"}'
"#;
        std::fs::write(&java, script).unwrap();
        std::fs::set_permissions(&java, std::fs::Permissions::from_mode(0o755)).unwrap();
        let dir = resources.path().to_path_buf();
        let start = || SidecarClient::spawn(Some(&dir), None, Arc::new(|_| {})).unwrap();

        let first = start();
        assert_eq!(first.call("system.ping", json!({})).await.unwrap_err(), SERVICE_STOPPED);
        assert!(first.is_closed());
        assert_eq!(start().call("system.ping", json!({})).await, Ok(json!("pong")));
    }

    #[tokio::test]
    async fn malformed_large_frame_does_not_hide_the_next_reply() {
        let (client, requests, mut writer) = transport_pair();
        let server = tokio::spawn(async move {
            let request = BufReader::new(requests).lines().next_line().await.unwrap().unwrap();
            let id = serde_json::from_str::<Value>(&request).unwrap()["id"].clone();
            writer.write_all(&vec![b'!'; STREAM_THRESHOLD * 3]).await.unwrap();
            writer.write_all(format!("\n{{\"id\":{id},\"result\":\"ok\"}}\n").as_bytes()).await.unwrap();
        });
        assert_eq!(client.call("ping", json!({})).await.unwrap(), "ok");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn large_notifications_preserve_unicode_and_the_next_frame() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (_client, _reader, mut writer) = transport_pair_with(Arc::new(move |msg| {
            tx.send(msg).unwrap();
        }));
        let body = json!({"method":"event","params":"\u{e9}\n".repeat(STREAM_THRESHOLD)});
        writer.write_all(body.to_string().as_bytes()).await.unwrap();
        writer.write_all(b"\n{\"method\":\"next\"}\n").await.unwrap();
        assert_eq!(rx.recv().await.unwrap(), body);
        assert_eq!(rx.recv().await.unwrap()["method"], "next");
    }

    #[tokio::test]
    async fn concurrent_calls_match_responses_out_of_order() {
        let (transport, server_reader, mut server_writer) = transport_pair();
        let server_task = tokio::spawn(async move {
            let mut lines = BufReader::new(server_reader).lines();
            let mut ids = Vec::new();
            while ids.len() < 2 {
                let line = lines.next_line().await.unwrap().unwrap();
                let msg: Value = serde_json::from_str(&line).unwrap();
                ids.push(msg.get("id").unwrap().as_u64().unwrap());
            }
            for id in ids.into_iter().rev() {
                let response = format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{id}}}\n");
                server_writer.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let t1 = transport.clone();
        let t2 = transport.clone();
        let (r1, r2) = tokio::join!(
            t1.call("system.ping", json!({})),
            t2.call("system.ping", json!({}))
        );
        server_task.await.unwrap();
        assert_eq!(r1.unwrap(), json!(1));
        assert_eq!(r2.unwrap(), json!(2));
    }

    #[tokio::test]
    async fn error_response_maps_to_err() {
        let (transport, server_reader, mut server_writer) = transport_pair();
        tokio::spawn(async move {
            let mut lines = BufReader::new(server_reader).lines();
            let line = lines.next_line().await.unwrap().unwrap();
            let msg: Value = serde_json::from_str(&line).unwrap();
            let id = msg.get("id").unwrap().as_u64().unwrap();
            let response = format!(
                "{{\"jsonrpc\":\"2.0\",\"id\":{id},\"error\":{{\"code\":-32601,\"message\":\"Method not found\"}}}}\n"
            );
            server_writer.write_all(response.as_bytes()).await.unwrap();
        });
        let result = transport.call("bad.method", json!({})).await;
        assert_eq!(result.unwrap_err(), "-32601: Method not found");
    }

    #[tokio::test]
    async fn transport_reports_closed_after_streams_drop() {
        let (transport, server_reader, server_writer) = transport_pair();
        assert!(!transport.is_closed());
        drop(server_writer);
        drop(server_reader);
        for _ in 0..100 {
            if transport.is_closed() {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("transport did not report closed");
    }

    #[tokio::test]
    async fn calls_after_response_eof_fail_without_waiting_for_the_timeout() {
        let (transport, _reader, writer) = transport_pair();
        drop(writer);
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            while !transport.is_closed() {
                tokio::task::yield_now().await;
            }
        }).await.unwrap();
        transport.set_timeout(std::time::Duration::from_millis(50));
        let err = transport.call("system.ping", json!({})).await.unwrap_err();
        assert_eq!(err, SERVICE_STOPPED);
    }

    #[tokio::test]
    async fn unanswered_call_times_out() {
        let (transport, _server_reader, _server_writer) = transport_pair();
        transport.set_timeout(std::time::Duration::from_millis(50));
        let err = transport.call("system.ping", json!({})).await.unwrap_err();
        assert!(err.contains("did not answer"), "{err}");
    }

    #[tokio::test]
    async fn a_transfer_that_passes_its_limit_is_stopped_in_the_sidecar() {
        let (transport, server_reader, _server_writer) = transport_pair();
        transport.set_timeout(std::time::Duration::from_millis(50));
        let err = transport.call("copy", json!({"transferId": "t-1"})).await.unwrap_err();
        assert!(err.contains("did not answer"), "{err}");
        let mut lines = BufReader::new(server_reader).lines();
        lines.next_line().await.unwrap();
        let next = tokio::time::timeout(std::time::Duration::from_secs(2), lines.next_line()).await;
        let cancel: Value = serde_json::from_str(&next.expect("a second request").unwrap().unwrap()).unwrap();
        assert_eq!(cancel["method"], "transfer.cancel");
        assert_eq!(cancel["params"], json!({"id": "t-1"}));
        assert!(cancel["id"].is_u64());
    }

    #[test]
    fn a_transfer_can_take_one_day() {
        let day = std::time::Duration::from_secs(24 * 60 * 60);
        assert_eq!(call_limit(DEFAULT_CALL_TIMEOUT, "s3.upload", &json!({})), day);
    }

    // The request is larger than the pipe, so the write does not end until the server reads.
    #[tokio::test]
    async fn a_timeout_during_the_write_keeps_the_next_request_complete() {
        let (transport, server_reader, mut server_writer) = transport_pair();
        transport.set_timeout(std::time::Duration::from_millis(50));
        let large = json!({"text": "x".repeat(64 * 1024)});
        let call = transport.call("large", large.clone());
        let blocked = tokio::time::timeout(std::time::Duration::from_secs(2), call).await;
        assert!(blocked.expect("the timeout covers the write").unwrap_err().contains("did not answer"));
        assert!(transport.call("late", json!({})).await.unwrap_err().contains("did not answer"));

        transport.set_timeout(std::time::Duration::from_secs(5));
        let server = tokio::spawn(async move {
            let mut lines = BufReader::new(server_reader).lines();
            let mut requests = Vec::new();
            loop {
                let line = lines.next_line().await.unwrap().unwrap();
                let request: Value = serde_json::from_str(&line).expect("a complete request");
                requests.push(request["method"].as_str().unwrap().to_string());
                if request["method"] == "next" {
                    let reply = format!("{{\"id\":{},\"result\":1}}\n", request["id"]);
                    server_writer.write_all(reply.as_bytes()).await.unwrap();
                    return requests;
                }
            }
        });
        assert_eq!(transport.call("next", json!({})).await, Ok(json!(1)));
        // A request that timed out before its write started is not sent.
        assert_eq!(server.await.unwrap(), ["large", "next"]);
    }

    // The reply comes after the default timeout of the transport.
    async fn slow_call(method: &str, params: Value) -> Result<Value, String> {
        let (transport, server_reader, mut server_writer) = transport_pair();
        transport.set_timeout(std::time::Duration::from_millis(50));
        tokio::spawn(async move {
            let line = BufReader::new(server_reader).lines().next_line().await.unwrap().unwrap();
            let id = serde_json::from_str::<Value>(&line).unwrap()["id"].clone();
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            let _ = server_writer.write_all(format!("{{\"id\":{id},\"result\":1}}\n").as_bytes()).await;
        });
        transport.call(method, params).await
    }

    #[tokio::test]
    async fn a_file_transfer_or_a_change_of_many_files_can_take_longer_than_other_calls() {
        let methods = [
            "hdfs.download",
            "hdfs.upload",
            "sftp.download",
            "sftp.upload",
            "sftp.delete",
            "s3.download",
            "s3.upload",
            "s3.rename",
            "s3.deleteFolder",
            "azure.download",
            "azure.upload",
            "azure.rename",
            "azure.deleteFolder",
        ];
        for method in methods {
            assert_eq!(slow_call(method, json!({})).await, Ok(json!(1)), "{method}");
        }
    }

    #[tokio::test]
    async fn the_operation_timeout_of_a_connection_extends_the_call_timeout() {
        assert_eq!(slow_call("spark.jobs", json!({"timeoutSec": 1})).await, Ok(json!(1)));
    }

    #[test]
    fn an_operation_timeout_out_of_range_gives_a_valid_limit() {
        let base = DEFAULT_CALL_TIMEOUT;
        let max = base + std::time::Duration::from_secs_f64(MAX_OPERATION_TIMEOUT_SECS);
        assert_eq!(call_limit(base, "spark.jobs", &json!({"timeoutSec": 1e300})), max);
        assert_eq!(call_limit(base, "spark.jobs", &json!({"timeoutSec": -5})), base);
    }

    #[tokio::test]
    async fn closed_stream_fails_pending_calls() {
        let (transport, server_reader, server_writer) = transport_pair();
        drop(server_reader);
        drop(server_writer);
        let result = transport.call("system.ping", json!({})).await;
        assert!(result.is_err());
    }
}
