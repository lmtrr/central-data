//! The ssh program of the user: its arguments, its start, and its errors.

use std::io::Read;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const ERROR_OUTPUT_TIMEOUT: Duration = Duration::from_millis(500);
// Shorter than WAIT_TIMEOUT of a tunnel, so that the error of ssh arrives before the tunnel gives up.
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

#[derive(Debug, PartialEq)]
pub struct SshDestination {
    // An alias, `host` or `user@host`. An IPv6 host has no brackets, because ssh reads them as a part of the name.
    target: String,
    port: Option<u16>,
}

impl SshDestination {
    // ssh reads `user@host:port` as a host with the name `host:port`, so the port must be an option.
    pub fn parse(value: &str) -> Result<Self, String> {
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

pub fn ssh_args(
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
pub fn spawn_with_app(program: &str, args: &[String]) -> std::io::Result<Child> {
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
pub fn error_output(child: &mut Child) -> String {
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
pub fn drain_stderr(child: &mut Child) {
    let Some(mut stderr) = child.stderr.take() else {
        return;
    };
    std::thread::spawn(move || std::io::copy(&mut stderr, &mut std::io::sink()));
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
