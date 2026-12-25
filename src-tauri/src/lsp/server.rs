//! A language server process and its messages.

use crate::sidecar::for_each_line;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{
    AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::Mutex;

const CONTENT_LENGTH_HEADER: &str = "content-length:";
const MAX_FRAME_BYTES: usize = 256 * 1024 * 1024;
const SERVER_EXIT_NOTIFICATION: &str = r#"{"jsonrpc":"2.0","method":"$/serverExit","params":{}}"#;
const SHUTDOWN_REQUEST: &str =
    r#"{"jsonrpc":"2.0","id":"central-data-shutdown","method":"shutdown"}"#;
const EXIT_NOTIFICATION: &str = r#"{"jsonrpc":"2.0","method":"exit"}"#;
const SHUTDOWN_WAIT: Duration = Duration::from_secs(2);

async fn write_frame<W: AsyncWrite + Unpin>(writer: &mut W, message: &str) -> std::io::Result<()> {
    let header = format!("Content-Length: {}\r\n\r\n", message.len());
    writer.write_all(header.as_bytes()).await?;
    writer.write_all(message.as_bytes()).await?;
    writer.flush().await
}

/// Reads one LSP message. Returns `None` at the end of the stream.
async fn read_frame<R: AsyncBufRead + Unpin>(reader: &mut R) -> std::io::Result<Option<String>> {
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
        self.child
            .lock()
            .await
            .wait()
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }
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
            assert!(read_frame(&mut BufReader::new(wire.as_bytes()))
                .await
                .is_err());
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
        assert!(
            exited.is_some(),
            "the app reported the exit of a server that still runs"
        );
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
}
