use std::collections::HashMap;
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const WAIT_TIMEOUT: Duration = Duration::from_secs(10);
// Shorter than WAIT_TIMEOUT, so that the error of ssh arrives before the tunnel gives up.
const SSH_CONNECT_TIMEOUT: &str = "ConnectTimeout=8";

pub struct Tunnel {
    pub ssh_host: String,
    pub remote_host: String,
    pub remote_port: u16,
    pub local_port: u16,
    child: Child,
}

impl Tunnel {
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
            && TcpStream::connect(("127.0.0.1", self.local_port)).is_ok()
    }

    fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct TunnelState {
    map: Mutex<HashMap<String, Tunnel>>,
    open_gates: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl TunnelState {
    pub fn open(
        &self,
        connection_id: &str,
        ssh_host: &str,
        remote_host: &str,
        remote_port: u16,
    ) -> Result<u16, String> {
        let destination = SshDestination::parse(ssh_host)?;
        self.open_with(connection_id, ssh_host, remote_host, remote_port, |local_port| {
            Command::new("ssh")
                .args(ssh_args(local_port, &destination, remote_host, remote_port))
                .stdin(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
        })
    }

    fn open_with(
        &self,
        connection_id: &str,
        ssh_host: &str,
        remote_host: &str,
        remote_port: u16,
        spawn: impl FnOnce(u16) -> std::io::Result<Child>,
    ) -> Result<u16, String> {
        // Two callers that open the same connection at the same time must share one ssh process.
        let gate = self
            .open_gates
            .lock()
            .expect("tunnel gates")
            .entry(connection_id.to_string())
            .or_default()
            .clone();
        let _open = gate.lock().expect("tunnel gate");
        // Close removes the gate. A later open gets a new gate for the same connection.
        let still_open = || {
            self.open_gates
                .lock()
                .expect("tunnel gates")
                .get(connection_id)
                .is_some_and(|current| Arc::ptr_eq(current, &gate))
        };
        {
            let mut map = self.map.lock().expect("tunnel map");
            if !still_open() {
                return Err(format!("ssh tunnel to {ssh_host} was closed while it opened"));
            }
            if let Some(t) = map.get_mut(connection_id) {
                if t.ssh_host == ssh_host
                    && t.remote_host == remote_host
                    && t.remote_port == remote_port
                    && t.alive()
                {
                    return Ok(t.local_port);
                }
                t.kill();
                map.remove(connection_id);
            }
        }
        let local_port = free_port()?;
        let mut child = spawn(local_port).map_err(|e| format!("cannot start ssh: {e}"))?;
        let opened = wait_for_port(local_port, &mut child);
        if opened {
            let mut map = self.map.lock().expect("tunnel map");
            if !still_open() {
                drop(map);
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("ssh tunnel to {ssh_host} was closed while it opened"));
            }
            drain_stderr(&mut child);
            map.insert(
                connection_id.to_string(),
                Tunnel {
                    ssh_host: ssh_host.to_string(),
                    remote_host: remote_host.to_string(),
                    remote_port,
                    local_port,
                    child,
                },
            );
            return Ok(local_port);
        }
        let exited = !matches!(child.try_wait(), Ok(None));
        let _ = child.kill();
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if !stderr.is_empty() {
            format!("ssh tunnel failed: {stderr}")
        } else if exited {
            format!("ssh exited before the tunnel to {ssh_host} opened")
        } else {
            format!("ssh tunnel to {ssh_host} did not open within 10 s")
        })
    }

    pub fn info(&self, connection_id: &str) -> Option<(String, u16)> {
        let mut map = self.map.lock().expect("tunnel map");
        map.get_mut(connection_id)
            .and_then(|t| t.alive().then(|| (t.ssh_host.clone(), t.local_port)))
    }

    pub fn close(&self, connection_id: &str) {
        let mut map = self.map.lock().expect("tunnel map");
        self.open_gates.lock().expect("tunnel gates").remove(connection_id);
        if let Some(mut t) = map.remove(connection_id) {
            t.kill();
        }
    }

    pub fn close_all(&self) {
        let mut map = self.map.lock().expect("tunnel map");
        self.open_gates.lock().expect("tunnel gates").clear();
        for (_, mut t) in map.drain() {
            t.kill();
        }
    }
}

#[derive(Debug, PartialEq)]
struct SshDestination {
    // An alias, `host` or `user@host`. An IPv6 host has no brackets, because ssh reads them as a part of the name.
    target: String,
    port: Option<u16>,
}

impl SshDestination {
    // ssh reads `user@host:port` as a host with the name `host:port`, so the port must be an option.
    fn parse(value: &str) -> Result<Self, String> {
        let invalid = || format!("Not a valid SSH host: {value}. Use an SSH alias, host, or user@host:port.");
        let value = value.trim();
        if value.starts_with("ssh://") {
            return Ok(Self { target: value.to_string(), port: None });
        }
        let (user, address) = match value.rsplit_once('@') {
            Some((user, address)) => (Some(user), address),
            None => (None, value),
        };
        let (host, port) = split_host_port(address).ok_or_else(invalid)?;
        // ssh reads a value that starts with "-" as an option, for example -oProxyCommand.
        if host.is_empty() || host.starts_with('-') || value.starts_with('-') {
            return Err(invalid());
        }
        let port = match port {
            Some(port) => Some(port.parse::<u16>().ok().filter(|p| *p != 0).ok_or_else(invalid)?),
            None => None,
        };
        let target = match user {
            Some(user) => format!("{user}@{host}"),
            None => host.to_string(),
        };
        Ok(Self { target, port })
    }
}

fn split_host_port(address: &str) -> Option<(&str, Option<&str>)> {
    if let Some(rest) = address.strip_prefix('[') {
        let (host, tail) = rest.split_once(']')?;
        if tail.is_empty() {
            return Some((host, None));
        }
        return Some((host, Some(tail.strip_prefix(':')?)));
    }
    match address.split_once(':') {
        // More than one colon is an IPv6 address without brackets.
        Some((_, rest)) if rest.contains(':') => Some((address, None)),
        Some((host, port)) => Some((host, Some(port))),
        None => Some((address, None)),
    }
}

fn ssh_args(
    local_port: u16,
    destination: &SshDestination,
    remote_host: &str,
    remote_port: u16,
) -> Vec<String> {
    let remote_host = if remote_host.contains(':') && !remote_host.starts_with('[') {
        format!("[{remote_host}]")
    } else {
        remote_host.to_string()
    };
    let mut args = vec!["-N".to_string()];
    for option in [
        "ExitOnForwardFailure=yes",
        "BatchMode=yes",
        "ServerAliveInterval=30",
        "StrictHostKeyChecking=accept-new",
        SSH_CONNECT_TIMEOUT,
    ] {
        args.extend(["-o".to_string(), option.to_string()]);
    }
    args.extend([
        "-L".to_string(),
        format!("127.0.0.1:{local_port}:{remote_host}:{remote_port}"),
    ]);
    if let Some(port) = destination.port {
        args.extend(["-p".to_string(), port.to_string()]);
    }
    args.extend(["--".to_string(), destination.target.clone()]);
    args
}

// ssh blocks when it writes to a full pipe.
fn drain_stderr(child: &mut Child) {
    let Some(mut stderr) = child.stderr.take() else {
        return;
    };
    std::thread::spawn(move || std::io::copy(&mut stderr, &mut std::io::sink()));
}

fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    listener
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| e.to_string())
}

fn wait_for_port(port: u16, child: &mut Child) -> bool {
    let start = Instant::now();
    while start.elapsed() < WAIT_TIMEOUT {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return true;
        }
        if !matches!(child.try_wait(), Ok(None)) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

pub fn ssh_hosts() -> Vec<String> {
    let Some(home) = std::env::var_os("HOME") else {
        return Vec::new();
    };
    let path = std::path::Path::new(&home).join(".ssh/config");
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    parse_ssh_hosts(&text)
}

fn parse_ssh_hosts(text: &str) -> Vec<String> {
    let mut hosts = Vec::new();
    for line in text.lines() {
        let is_separator = |c: char| c.is_whitespace() || c == '=';
        let Some((keyword, rest)) = line.trim().split_once(is_separator) else {
            continue;
        };
        if !keyword.eq_ignore_ascii_case("host") {
            continue;
        }
        let names = rest.split('#').next().unwrap_or_default();
        for name in names.split(is_separator).filter(|n| !n.is_empty()) {
            if !name.contains('*') && !name.contains('?') && !name.contains('!') {
                hosts.push(name.to_string());
            }
        }
    }
    hosts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_opens_for_one_connection_start_one_process() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let state = Arc::new(TunnelState::default());
        let spawned = Arc::new(AtomicUsize::new(0));
        let listeners = Arc::new(Mutex::new(Vec::new()));
        let callers: Vec<_> = (0..2)
            .map(|_| {
                let (state, spawned, listeners) =
                    (state.clone(), spawned.clone(), listeners.clone());
                std::thread::spawn(move || {
                    state.open_with("conn-1", "ssh-host", "remote", 80, |port| {
                        spawned.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(300));
                        let listener = TcpListener::bind(("127.0.0.1", port))?;
                        listeners.lock().unwrap().push(listener);
                        Command::new("sleep").arg("30").spawn()
                    })
                })
            })
            .collect();
        let ports: Vec<u16> = callers
            .into_iter()
            .map(|c| c.join().unwrap().expect("tunnel opens"))
            .collect();
        state.close_all();
        assert_eq!(spawned.load(Ordering::SeqCst), 1);
        assert_eq!(ports[0], ports[1]);
    }

    #[test]
    fn closing_a_connection_cancels_queued_opens_too() {
        let state = Arc::new(TunnelState::default());
        let listeners = Arc::new(Mutex::new(Vec::new()));
        let entered = Arc::new(std::sync::Barrier::new(2));
        let release = Arc::new(std::sync::Barrier::new(2));
        let open = |first: bool| {
            let state = state.clone();
            let listeners = listeners.clone();
            let entered = entered.clone();
            let release = release.clone();
            std::thread::spawn(move || {
                state.open_with("queued", "local-test", "remote", 80, |port| {
                    if first {
                        entered.wait();
                        release.wait();
                    }
                    listeners.lock().unwrap().push(TcpListener::bind(("127.0.0.1", port))?);
                    Command::new("sleep").arg("30").spawn()
                })
            })
        };
        let first = open(true);
        entered.wait();
        let second = open(false);
        let start = Instant::now();
        while Arc::strong_count(&state.open_gates.lock().unwrap()["queued"]) < 3 {
            assert!(start.elapsed() < Duration::from_secs(5));
            std::thread::yield_now();
        }
        state.close("queued");
        release.wait();
        let results = [first.join().unwrap(), second.join().unwrap()];
        let registered = state.info("queued");
        state.close_all();
        assert!(results.iter().all(Result::is_err), "{results:?}");
        assert!(registered.is_none());
    }

    #[test]
    fn open_fails_fast_when_the_process_exits() {
        let state = TunnelState::default();
        let start = Instant::now();
        let result = state.open_with("conn-2", "ssh-host", "remote", 80, |_port| {
            Command::new("false").stderr(Stdio::piped()).spawn()
        });
        assert!(result.is_err());
        assert!(start.elapsed() < Duration::from_secs(5), "{:?}", start.elapsed());
    }

    #[test]
    fn an_open_tunnel_keeps_running_when_ssh_writes_many_errors() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("written");
        let script = format!("head -c 300000 /dev/zero >&2; touch '{}'; sleep 30", marker.display());
        let state = TunnelState::default();
        let mut listener = None;
        state
            .open_with("noisy", "ssh-host", "remote", 80, |port| {
                listener = Some(TcpListener::bind(("127.0.0.1", port))?);
                Command::new("sh").args(["-c", &script]).stderr(Stdio::piped()).spawn()
            })
            .expect("tunnel opens");
        let start = Instant::now();
        while !marker.exists() && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(50));
        }
        state.close_all();
        assert!(marker.exists(), "ssh is blocked on its error output");
    }

    #[test]
    fn ssh_hosts_accepts_any_keyword_case_and_the_equals_form() {
        let config = "host alpha\nHost=beta\n  HOST gamma delta*\nHostName ignored.example\n";
        assert_eq!(parse_ssh_hosts(config), vec!["alpha", "beta", "gamma"]);
    }

    #[test]
    fn ssh_hosts_ignores_a_comment_after_the_names() {
        assert_eq!(parse_ssh_hosts("Host prod # main box\n"), vec!["prod"]);
    }

    #[test]
    fn close_during_an_open_leaves_no_tunnel() {
        use std::sync::Arc;

        let state = Arc::new(TunnelState::default());
        let listeners = Arc::new(Mutex::new(Vec::new()));
        let opener = {
            let (state, listeners) = (state.clone(), listeners.clone());
            std::thread::spawn(move || {
                state.open_with("conn-3", "ssh-host", "remote", 80, |port| {
                    std::thread::sleep(Duration::from_millis(300));
                    listeners.lock().unwrap().push(TcpListener::bind(("127.0.0.1", port))?);
                    Command::new("sleep").arg("30").spawn()
                })
            })
        };
        std::thread::sleep(Duration::from_millis(100));
        state.close("conn-3");
        let opened = opener.join().unwrap();
        let registered = state.info("conn-3");
        state.close_all();
        assert!(opened.is_err(), "{opened:?}");
        assert!(registered.is_none());
    }

    fn parsed(value: &str) -> (String, Option<u16>) {
        let destination = SshDestination::parse(value).expect(value);
        (destination.target, destination.port)
    }

    #[test]
    fn an_ssh_host_can_have_a_port() {
        for (value, target, port) in [
            ("prod-alias", "prod-alias", None),
            ("me@bastion", "me@bastion", None),
            ("me@bastion:2222", "me@bastion", Some(2222)),
            ("me@corp.example@bastion:2222", "me@corp.example@bastion", Some(2222)),
            ("me@[fe80::1]:2222", "me@fe80::1", Some(2222)),
            ("[::1]", "::1", None),
            ("me@fe80::1", "me@fe80::1", None),
            ("ssh://me@bastion:2222", "ssh://me@bastion:2222", None),
        ] {
            assert_eq!(parsed(value), (target.to_string(), port), "{value}");
        }
    }

    #[test]
    fn an_ssh_host_that_is_an_option_or_has_a_bad_port_is_refused() {
        let state = TunnelState::default();
        for bad in ["-oProxyCommand=true", " -v", "me@-oProxyCommand=true", "host:", "host:0", "host:99999", "[::1", ""] {
            let error = state.open("bad", bad, "remote", 80).unwrap_err();
            assert!(error.contains("Not a valid SSH host"), "{bad}: {error}");
        }
    }

    #[test]
    fn ssh_gets_the_destination_after_the_end_of_the_options() {
        let destination = SshDestination::parse("me@bastion:2222").unwrap();
        let args = ssh_args(5000, &destination, "namenode", 9870).join(" ");
        assert!(args.contains("-L 127.0.0.1:5000:namenode:9870"), "{args}");
        assert!(args.contains("-o ConnectTimeout="), "{args}");
        assert!(args.ends_with("-p 2222 -- me@bastion"), "{args}");
    }

    #[test]
    fn an_ipv6_remote_host_has_brackets_in_the_forward() {
        let destination = SshDestination::parse("bastion").unwrap();
        for remote in ["fd00::5", "[fd00::5]"] {
            let args = ssh_args(5000, &destination, remote, 80);
            assert!(args.contains(&"127.0.0.1:5000:[fd00::5]:80".to_string()), "{args:?}");
        }
    }

    #[test]
    fn tunnel_live() {
        let Ok(ssh_host) = std::env::var("CD_LIVE") else {
            return;
        };
        let state = TunnelState::default();
        let port = state
            .open("live-check", &ssh_host, "localhost", 18080)
            .expect("tunnel opens");
        assert!(port > 0);
        eprintln!("local port: {port}");
        assert!(TcpStream::connect(("127.0.0.1", port)).is_ok());
        let port2 = state.open("live-check", &ssh_host, "localhost", 18080).unwrap();
        assert_eq!(port, port2);
        state.close("live-check");
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    }
}
