use std::collections::HashMap;
use std::io::Read;
use std::net::{TcpListener, TcpStream};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const FORWARD_REFUSED: &str = "Could not request local forwarding";
const ERROR_OUTPUT_TIMEOUT: Duration = Duration::from_millis(500);
const WAIT_TIMEOUT: Duration = Duration::from_secs(10);
// Shorter than WAIT_TIMEOUT, so that the error of ssh arrives before the tunnel gives up.
const SSH_CONNECT_TIMEOUT: &str = "ConnectTimeout=8";
// ssh must see a lost connection soon after the Mac wakes or changes its network.
const SERVER_ALIVE: [&str; 2] = ["ServerAliveInterval=5", "ServerAliveCountMax=3"];
// Without these, the ControlMaster of the user keeps the forward, and the app cannot close it.
const NO_SHARED_CONNECTION: [&str; 2] = ["ControlMaster=no", "ControlPath=none"];
// The system closes the input pipe when the app ends in any way, also after SIGKILL. The background shell then stops
// its process group, which has only ssh and the programs that ssh started. The number of the group stays in use while
// this shell runs, so the signal cannot go to a different process. `exec` gives the process ID of the shell to ssh.
const RUN_WITH_APP: &str = r#"exec 3<&0 </dev/null
(read -r _ <&3; kill -9 0) >/dev/null 2>&1 &
exec "$@" 3<&-"#;
const MAX_SECOND_TUNNELS: usize = 8;
/// A request can work without this tunnel, so it must not wait for the same failure each time.
pub const STANDBY_KIND: &str = "standby";
const STANDBY_FAILURE_MEMORY: Duration = Duration::from_secs(60);

// A connection ID is a UUID, so it has no separator.
const ID_SEPARATOR: char = ':';

pub fn second_tunnel_id(connection_id: &str, kind: &str, host: &str, port: u16) -> String {
    [connection_id, kind, host, &port.to_string()].join(&ID_SEPARATOR.to_string())
}

// The main tunnel has no owner, because its ID is the connection ID.
fn owner_of_second(tunnel_id: &str) -> Option<&str> {
    tunnel_id.split_once(ID_SEPARATOR).map(|(connection_id, _)| connection_id)
}

fn belongs_to(tunnel_id: &str, connection_id: &str) -> bool {
    tunnel_id == connection_id || owner_of_second(tunnel_id) == Some(connection_id)
}

/// An open tunnel. A second tunnel is not stopped to make room for a new one while a caller keeps this value.
#[derive(Debug, Clone)]
pub struct TunnelLease {
    pub local_port: u16,
    users: Arc<()>,
}

pub struct Tunnel {
    pub ssh_host: String,
    pub remote_host: String,
    pub remote_port: u16,
    lease: TunnelLease,
    last_used: Instant,
    child: Child,
}

impl Tunnel {
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
            && TcpStream::connect(("127.0.0.1", self.lease.local_port)).is_ok()
    }

    // The tunnel itself has one reference. Each lease of a caller has one more.
    fn in_use(&self) -> bool {
        Arc::strong_count(&self.lease.users) > 1
    }

    // The wait also closes the input pipe, and this ends the background shell of RUN_WITH_APP.
    fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct FailedOpen {
    at: Instant,
    ssh_host: String,
    error: String,
}

impl FailedOpen {
    fn is_recent(&self) -> bool {
        self.at.elapsed() < STANDBY_FAILURE_MEMORY
    }
}

fn is_standby(tunnel_id: &str) -> bool {
    tunnel_id.split(ID_SEPARATOR).nth(1) == Some(STANDBY_KIND)
}

/// One caller opens a tunnel, and the others wait. The value is the last failure.
type OpenGate = Arc<Mutex<Option<FailedOpen>>>;

#[derive(Default)]
pub struct TunnelState {
    map: Mutex<HashMap<String, Tunnel>>,
    open_gates: Mutex<HashMap<String, OpenGate>>,
}

fn stop_least_recently_used(map: &mut HashMap<String, Tunnel>, connection_id: &str) {
    let second = || map.iter().filter(|(id, _)| owner_of_second(id) == Some(connection_id));
    let excess = second().count().saturating_sub(MAX_SECOND_TUNNELS);
    let mut idle: Vec<_> = second()
        .filter(|(_, t)| !t.in_use())
        .map(|(id, t)| (t.last_used, id.clone()))
        .collect();
    idle.sort();
    for (_, id) in idle.into_iter().take(excess) {
        if let Some(mut t) = map.remove(&id) {
            t.kill();
        }
    }
}

impl TunnelState {
    pub fn open(
        &self,
        tunnel_id: &str,
        ssh_host: &str,
        remote_host: &str,
        remote_port: u16,
    ) -> Result<TunnelLease, String> {
        let destination = SshDestination::parse(ssh_host)?;
        self.open_with(tunnel_id, ssh_host, remote_host, remote_port, |local_port| {
            spawn_with_app("ssh", &ssh_args(local_port, &destination, remote_host, remote_port))
        })
    }

    fn open_with(
        &self,
        tunnel_id: &str,
        ssh_host: &str,
        remote_host: &str,
        remote_port: u16,
        spawn: impl FnOnce(u16) -> std::io::Result<Child>,
    ) -> Result<TunnelLease, String> {
        // Two callers that open the same tunnel at the same time must share one ssh process.
        let gate = self
            .open_gates
            .lock()
            .expect("tunnel gates")
            .entry(tunnel_id.to_string())
            .or_default()
            .clone();
        let waits_since = Instant::now();
        let mut last_failure = gate.lock().expect("tunnel gate");
        // Close removes the gate. A later open gets a new gate for the same tunnel.
        let still_open = || {
            self.open_gates
                .lock()
                .expect("tunnel gates")
                .get(tunnel_id)
                .is_some_and(|current| Arc::ptr_eq(current, &gate))
        };
        {
            let mut map = self.map.lock().expect("tunnel map");
            if !still_open() {
                return Err(format!("ssh tunnel to {ssh_host} was closed while it opened"));
            }
            // Each caller that waited would else wait for the same timeout again.
            let is_known = |f: &&FailedOpen| {
                f.at >= waits_since || (is_standby(tunnel_id) && f.ssh_host == ssh_host && f.is_recent())
            };
            if let Some(failure) = last_failure.as_ref().filter(is_known) {
                return Err(failure.error.clone());
            }
            self.drop_unused_gates(&map);
            if let Some(t) = map.get_mut(tunnel_id) {
                if t.ssh_host == ssh_host
                    && t.remote_host == remote_host
                    && t.remote_port == remote_port
                    && t.alive()
                {
                    t.last_used = Instant::now();
                    return Ok(t.lease.clone());
                }
                t.kill();
                map.remove(tunnel_id);
            }
        }
        let local_port = free_port()?;
        let mut child = spawn(local_port).map_err(|e| format!("cannot start ssh: {e}"))?;
        let opened = wait_for_port(local_port, &mut child, still_open);
        if opened || !still_open() {
            let mut map = self.map.lock().expect("tunnel map");
            if !still_open() {
                drop(map);
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("ssh tunnel to {ssh_host} was closed while it opened"));
            }
            drain_stderr(&mut child);
            let lease = TunnelLease { local_port, users: Arc::new(()) };
            map.insert(
                tunnel_id.to_string(),
                Tunnel {
                    ssh_host: ssh_host.to_string(),
                    remote_host: remote_host.to_string(),
                    remote_port,
                    lease: lease.clone(),
                    last_used: Instant::now(),
                    child,
                },
            );
            if let Some(connection_id) = owner_of_second(tunnel_id) {
                stop_least_recently_used(&mut map, connection_id);
            }
            return Ok(lease);
        }
        let exited = !matches!(child.try_wait(), Ok(None));
        let _ = child.kill();
        let _ = child.wait();
        let stderr = error_output(&mut child);
        let error = if stderr.contains(FORWARD_REFUSED) {
            format!("ssh tunnel failed: {stderr}\nA LocalForward line for {ssh_host} in the SSH config can use a port that is not free.")
        } else if !stderr.is_empty() {
            format!("ssh tunnel failed: {stderr}")
        } else if exited {
            format!("ssh exited before the tunnel to {ssh_host} opened")
        } else {
            format!("ssh tunnel to {ssh_host} did not open within 10 s")
        };
        *last_failure = Some(FailedOpen { at: Instant::now(), ssh_host: ssh_host.to_string(), error: error.clone() });
        Err(error)
    }

    // A gate with more than one reference is in use by an open. New references need the lock of open_gates.
    fn drop_unused_gates(&self, map: &HashMap<String, Tunnel>) {
        let remembers_failure = |id: &str, gate: &OpenGate| {
            is_standby(id) && gate.try_lock().is_ok_and(|f| f.as_ref().is_some_and(FailedOpen::is_recent))
        };
        self.open_gates
            .lock()
            .expect("tunnel gates")
            .retain(|id, gate| map.contains_key(id) || Arc::strong_count(gate) > 1 || remembers_failure(id, gate));
    }

    pub fn info(&self, connection_id: &str) -> Option<(String, u16)> {
        let mut map = self.map.lock().expect("tunnel map");
        map.get_mut(connection_id)
            .and_then(|t| t.alive().then(|| (t.ssh_host.clone(), t.lease.local_port)))
    }

    pub fn close(&self, connection_id: &str) {
        let mut map = self.map.lock().expect("tunnel map");
        self.open_gates
            .lock()
            .expect("tunnel gates")
            .retain(|id, _| !belongs_to(id, connection_id));
        map.retain(|id, t| {
            if !belongs_to(id, connection_id) {
                return true;
            }
            t.kill();
            false
        });
    }

    pub fn close_all(&self) {
        let mut map = self.map.lock().expect("tunnel map");
        let gates = std::mem::take(&mut *self.open_gates.lock().expect("tunnel gates"));
        for (_, mut t) in map.drain() {
            t.kill();
        }
        drop(map);
        // An open sees that its gate is gone, stops its ssh process, and only then frees the gate.
        for gate in gates.into_values() {
            drop(gate.lock());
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
        SERVER_ALIVE[0],
        SERVER_ALIVE[1],
        NO_SHARED_CONNECTION[0],
        NO_SHARED_CONNECTION[1],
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

/// Starts a program that ends when the app ends. The result is the process of the program itself.
fn spawn_with_app(program: &str, args: &[String]) -> std::io::Result<Child> {
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", RUN_WITH_APP, "sh", program])
        .args(args)
        .stdin(Stdio::piped())
        .stderr(Stdio::piped());
    // SAFETY: the closure runs between fork and exec. It only calls setsid, which is async-signal-safe, and reads errno.
    unsafe { command.pre_exec(start_session) };
    command.spawn()
}

// The system stops a background process that reads the terminal, for example the ssh of a jump host that asks for a
// passphrase. Without a terminal, ssh fails at once with its own error. A new session also has a new process group.
fn start_session() -> std::io::Result<()> {
    // SAFETY: setsid has no arguments and does not use memory of this process.
    if unsafe { libc::setsid() } == -1 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

// A process that a ProxyCommand started can keep the pipe open after the end of ssh.
fn error_output(child: &mut Child) -> String {
    let Some(mut stderr) = child.stderr.take() else {
        return String::new();
    };
    let (sender, chunks) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut chunk = [0; 4096];
        while let Ok(length @ 1..) = stderr.read(&mut chunk) {
            if sender.send(chunk[..length].to_vec()).is_err() {
                return;
            }
        }
    });
    let deadline = Instant::now() + ERROR_OUTPUT_TIMEOUT;
    let mut output = Vec::new();
    while let Ok(chunk) = chunks.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        output.extend(chunk);
    }
    String::from_utf8_lossy(&output).trim().to_string()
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

fn wait_for_port(port: u16, child: &mut Child, still_wanted: impl Fn() -> bool) -> bool {
    let start = Instant::now();
    while still_wanted() && start.elapsed() < WAIT_TIMEOUT {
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

#[cfg(test)]
mod tests {
    use super::*;

    // A process that a parallel test starts holds a copy of the listener of free_port until its exec.
    fn listen(port: u16) -> std::io::Result<TcpListener> {
        let start = Instant::now();
        loop {
            match TcpListener::bind(("127.0.0.1", port)) {
                Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && start.elapsed() < Duration::from_secs(2) => {
                    std::thread::sleep(Duration::from_millis(5));
                }
                result => return result,
            }
        }
    }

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
                        let listener = listen(port)?;
                        listeners.lock().unwrap().push(listener);
                        Command::new("sleep").arg("30").spawn()
                    })
                })
            })
            .collect();
        let ports: Vec<u16> = callers
            .into_iter()
            .map(|c| c.join().unwrap().expect("tunnel opens").local_port)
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
                    listeners.lock().unwrap().push(listen(port)?);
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
                listener = Some(listen(port)?);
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

    #[derive(Default)]
    struct FakeTunnels {
        state: TunnelState,
        listeners: Vec<TcpListener>,
    }

    impl FakeTunnels {
        fn open(&mut self, tunnel_id: &str, host: &str) -> u32 {
            let listeners = &mut self.listeners;
            self.state
                .open_with(tunnel_id, "ssh-host", host, 8042, |port| {
                    listeners.push(listen(port)?);
                    Command::new("sleep").arg("30").spawn()
                })
                .expect("tunnel opens");
            self.state.map.lock().unwrap()[tunnel_id].child.id()
        }

        fn open_node(&mut self, connection_id: &str, host: &str) -> u32 {
            self.open(&second_tunnel_id(connection_id, "node", host, 8042), host)
        }
    }

    impl Drop for FakeTunnels {
        fn drop(&mut self) {
            self.state.close_all();
        }
    }

    fn running(pid: u32) -> bool {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    }

    #[test]
    fn two_nodes_of_one_connection_keep_both_tunnels() {
        let mut tunnels = FakeTunnels::default();
        let first = tunnels.open_node("conn", "node-1");
        let second = tunnels.open_node("conn", "node-2");
        assert!(running(first), "the second node stopped the tunnel of the first node");
        assert!(running(second));
        assert_eq!(tunnels.open_node("conn", "node-1"), first);
    }

    #[test]
    fn a_second_tunnel_above_the_limit_stops_the_least_recently_used_one() {
        let mut tunnels = FakeTunnels::default();
        let main = tunnels.open("conn", "main");
        let other = tunnels.open_node("other", "node-0");
        let nodes: Vec<u32> = (0..MAX_SECOND_TUNNELS)
            .map(|n| tunnels.open_node("conn", &format!("node-{n}")))
            .collect();
        assert!(nodes.iter().all(|pid| running(*pid)));
        tunnels.open_node("conn", "node-0");
        let newest = tunnels.open_node("conn", "node-new");
        let stopped: Vec<usize> = (0..nodes.len()).filter(|n| !running(nodes[*n])).collect();
        assert_eq!(stopped, [1]);
        assert!([main, other, newest].into_iter().all(running));
    }

    #[test]
    fn a_tunnel_with_a_running_request_is_not_stopped_for_a_new_one() {
        let mut tunnels = FakeTunnels::default();
        let busy = tunnels.open_node("conn", "node-busy");
        let lease = tunnels.state.map.lock().unwrap()[&second_tunnel_id("conn", "node", "node-busy", 8042)].lease.clone();
        let open_nodes = |tunnels: &mut FakeTunnels, name: &str| -> Vec<u32> {
            (0..MAX_SECOND_TUNNELS).map(|n| tunnels.open_node("conn", &format!("{name}-{n}"))).collect()
        };
        let idle = open_nodes(&mut tunnels, "idle");
        assert!(running(busy));
        assert!(!running(idle[0]));
        drop(lease);
        open_nodes(&mut tunnels, "later");
        assert!(!running(busy));
    }

    #[test]
    fn a_close_stops_all_tunnels_of_its_connection_only() {
        let mut tunnels = FakeTunnels::default();
        let closed = [
            tunnels.open("conn", "main"),
            tunnels.open_node("conn", "node-1"),
            tunnels.open_node("conn", "node-2"),
        ];
        let kept = [tunnels.open("conn-2", "main"), tunnels.open_node("conn-2", "node-1")];
        tunnels.state.close("conn");
        assert!(!closed.into_iter().any(running));
        assert!(kept.into_iter().all(running));
    }

    #[test]
    fn close_during_an_open_leaves_no_tunnel() {
        for tunnel_id in ["conn-3".to_string(), second_tunnel_id("conn-3", "node", "node-1", 8042)] {
            let state = Arc::new(TunnelState::default());
            let listeners = Arc::new(Mutex::new(Vec::new()));
            let opener = {
                let (state, listeners, tunnel_id) = (state.clone(), listeners.clone(), tunnel_id.clone());
                std::thread::spawn(move || {
                    state.open_with(&tunnel_id, "ssh-host", "remote", 80, |port| {
                        std::thread::sleep(Duration::from_millis(300));
                        listeners.lock().unwrap().push(listen(port)?);
                        Command::new("sleep").arg("30").spawn()
                    })
                })
            };
            std::thread::sleep(Duration::from_millis(100));
            state.close("conn-3");
            let opened = opener.join().unwrap();
            let registered = state.info(&tunnel_id);
            state.close_all();
            assert!(opened.is_err(), "{tunnel_id}: {opened:?}");
            assert!(registered.is_none());
        }
    }

    #[test]
    fn close_all_stops_an_ssh_process_that_still_opens() {
        let state = Arc::new(TunnelState::default());
        let (sender, pid) = std::sync::mpsc::channel();
        let opener = {
            let state = state.clone();
            std::thread::spawn(move || {
                state.open_with("conn", "ssh-host", "remote", 80, |_port| {
                    let child = Command::new("sleep").arg("30").spawn()?;
                    sender.send(child.id()).unwrap();
                    Ok(child)
                })
            })
        };
        let pid = pid.recv().unwrap();
        state.close_all();
        assert!(!running(pid));
        assert!(opener.join().unwrap().is_err());
    }

    #[test]
    fn callers_that_wait_for_one_tunnel_get_the_error_of_its_failed_open() {
        let state = Arc::new(TunnelState::default());
        let fail = |state: &TunnelState| {
            state.open_with("conn", "ssh-host", "remote", 80, |_port| {
                Command::new("sh").args(["-c", "sleep 0.3; echo no route >&2; exit 1"]).stderr(Stdio::piped()).spawn()
            })
        };
        let start = Instant::now();
        let callers: Vec<_> = (0..5)
            .map(|_| {
                let state = state.clone();
                std::thread::spawn(move || fail(&state).unwrap_err())
            })
            .collect();
        for caller in callers {
            assert!(caller.join().unwrap().contains("no route"));
        }
        assert!(start.elapsed() < Duration::from_millis(1000), "{:?}", start.elapsed());
        let retry = Instant::now();
        fail(&state).unwrap_err();
        assert!(retry.elapsed() >= Duration::from_millis(300), "a new call must try again");
    }

    #[test]
    fn a_failed_standby_tunnel_is_not_opened_again_for_some_time() {
        let state = TunnelState::default();
        let standby = second_tunnel_id("conn", STANDBY_KIND, "rm2", 8088);
        let starts = std::cell::Cell::new(0);
        let fail = |tunnel_id: &str, ssh_host: &str| {
            let result = state.open_with(tunnel_id, ssh_host, "rm2", 8088, |_port| {
                starts.set(starts.get() + 1);
                Command::new("sh").args(["-c", "echo no route >&2; exit 1"]).stderr(Stdio::piped()).spawn()
            });
            assert!(result.unwrap_err().contains("no route"));
            starts.get()
        };
        assert_eq!(fail(&standby, "jump"), 1);
        // The open of a different tunnel removes the gates that nobody uses.
        assert_eq!(fail("conn", "jump"), 2);
        assert_eq!(fail(&standby, "jump"), 2);
        assert_eq!(fail(&standby, "other-jump"), 3);
        state.close("conn");
        assert_eq!(fail(&standby, "other-jump"), 4);

        let gate = state.open_gates.lock().unwrap()[&standby].clone();
        gate.lock().unwrap().as_mut().unwrap().at -= STANDBY_FAILURE_MEMORY;
        drop(gate);
        assert_eq!(fail(&standby, "other-jump"), 5);
    }

    #[test]
    fn a_failed_open_does_not_wait_for_a_process_that_keeps_the_error_pipe() {
        let state = TunnelState::default();
        let start = Instant::now();
        let error = state
            .open_with("conn", "ssh-host", "remote", 80, |_port| {
                Command::new("sh").args(["-c", "echo no route >&2; sleep 5 & exit 1"]).stderr(Stdio::piped()).spawn()
            })
            .unwrap_err();
        assert!(error.contains("no route"), "{error}");
        assert!(start.elapsed() < Duration::from_secs(3), "{:?}", start.elapsed());
    }

    const APP_PROCESS_ENV: &str = "CD_TEST_APP_PROCESS";
    const CHILD_PREFIX: &str = "child=";

    fn spawn_sleep() -> Child {
        spawn_with_app("sleep", &["30".to_string()]).unwrap()
    }

    fn group_ends(pid: u32) -> bool {
        let start = Instant::now();
        // SAFETY: signal 0 only checks that the group has a process.
        while unsafe { libc::killpg(pid as libc::pid_t, 0) } == 0 || running(pid) {
            if start.elapsed() > Duration::from_secs(5) {
                return false;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        true
    }

    // The next test runs this one in a second process, which has the role of the app.
    #[test]
    fn app_process() {
        if std::env::var_os(APP_PROCESS_ENV).is_none() {
            return;
        }
        let mut child = spawn_sleep();
        eprintln!("{CHILD_PREFIX}{}", child.id());
        std::thread::sleep(Duration::from_secs(30));
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn ssh_ends_when_the_app_is_killed() {
        use std::io::BufRead;
        let mut app = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "tunnel::tests::app_process", "--nocapture"])
            .env(APP_PROCESS_ENV, "1")
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let pid = std::io::BufReader::new(app.stderr.take().unwrap())
            .lines()
            .find_map(|line| line.unwrap().strip_prefix(CHILD_PREFIX)?.parse::<u32>().ok())
            .expect("the ID of the child");
        std::thread::sleep(Duration::from_millis(300));
        assert!(running(pid));
        app.kill().unwrap();
        app.wait().unwrap();
        let ended = group_ends(pid);
        if !ended {
            // SAFETY: the check found this process, which the test started.
            unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
        }
        assert!(ended, "ssh continues without the app");
    }

    #[test]
    fn a_kill_stops_ssh_at_once_and_leaves_no_process() {
        let mut tunnel = Tunnel {
            ssh_host: "ssh-host".into(),
            remote_host: "remote".into(),
            remote_port: 80,
            lease: TunnelLease { local_port: 0, users: Arc::new(()) },
            last_used: Instant::now(),
            child: spawn_sleep(),
        };
        let pid = tunnel.child.id();
        std::thread::sleep(Duration::from_millis(300));
        assert!(running(pid));
        tunnel.kill();
        assert!(!running(pid));
        assert!(group_ends(pid));
    }

    #[test]
    fn the_app_gets_the_exit_code_and_the_errors_of_ssh_and_the_shell_does_not_read_the_arguments() {
        let argument = "a  b; $(echo no) `echo no` \"'";
        let args = ["-c", "printf %s \"$1\" >&2; exit 7", "ssh", argument].map(String::from);
        let mut child = spawn_with_app("sh", &args).unwrap();
        assert_eq!(error_output(&mut child), argument);
        assert_eq!(child.wait().unwrap().code(), Some(7));
    }

    #[test]
    fn ssh_starts_in_its_own_session_without_a_terminal() {
        let script = "(: </dev/tty) 2>/dev/null && echo terminal >&2; sleep 1";
        let mut child = spawn_with_app("sh", &["-c".to_string(), script.to_string()]).unwrap();
        let pid = child.id() as libc::pid_t;
        // SAFETY: getsid only reads the session ID of a process.
        let session = unsafe { libc::getsid(pid) };
        let output = error_output(&mut child);
        child.wait().unwrap();
        assert_eq!(output, "", "ssh can open the terminal");
        assert_eq!(session, pid);
    }

    #[test]
    fn ssh_does_not_share_the_connection_of_the_user() {
        let destination = SshDestination::parse("bastion").unwrap();
        let args = ssh_args(5000, &destination, "namenode", 9870).join(" ");
        assert!(args.contains("-o ControlMaster=no -o ControlPath=none"), "{args}");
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
            .expect("tunnel opens")
            .local_port;
        assert!(port > 0);
        eprintln!("local port: {port}");
        assert!(TcpStream::connect(("127.0.0.1", port)).is_ok());
        let port2 = state.open("live-check", &ssh_host, "localhost", 18080).unwrap().local_port;
        assert_eq!(port, port2);
        state.close("live-check");
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    }
}
