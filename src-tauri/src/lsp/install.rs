//! Installs the language servers with programs that have a fixed version and checksum.

use super::layout::{Layout, ServerKind};
use crate::sidecar::for_each_line;
use std::path::Path;
use std::process::Stdio;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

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
// A download that is slow can continue. One without data stops.
const DOWNLOAD_LIMITS: [&str; 6] = [
    "--connect-timeout",
    "30",
    "--speed-limit",
    "1",
    "--speed-time",
    "60",
];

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

pub(super) async fn run_step(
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
            .args(DOWNLOAD_LIMITS)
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
    // The program gets its final name in one step, so a stop of the app leaves no incomplete program.
    let parts = layout.bin().join("uv.download");
    tokio::fs::create_dir_all(&parts)
        .await
        .map_err(|e| e.to_string())?;
    let archive = parts.join("uv.tar.gz");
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
            .arg(&parts),
        progress,
    )
    .await?;
    tokio::fs::rename(parts.join("uv"), layout.uv())
        .await
        .map_err(|e| e.to_string())?;
    let _ = tokio::fs::remove_dir_all(parts).await;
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
    let archive = program.with_extension("download.gz");
    download_verified(url, sha256, &archive, progress).await?;
    unpack_program(&archive, program, progress).await
}

/// The program gets its final name in one step, so a stop of the app leaves no incomplete program.
async fn unpack_program(
    archive: &Path,
    program: &Path,
    progress: &(impl Fn(String) + Sync),
) -> Result<(), String> {
    run_step(
        Command::new("/usr/bin/gunzip").arg("-f").arg(archive),
        progress,
    )
    .await?;
    let unpacked = archive.with_extension("");
    run_step(
        Command::new("/bin/chmod").arg("+x").arg(&unpacked),
        progress,
    )
    .await?;
    tokio::fs::rename(unpacked, program)
        .await
        .map_err(|e| e.to_string())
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

/// Installs the server. After a stop in the middle, the marker file shows that the server is not complete.
pub(super) async fn install(
    layout: &Layout,
    kind: ServerKind,
    packages: &[String],
    progress: &(impl Fn(String) + Sync),
) -> Result<(), String> {
    let marker = layout.install_marker(kind);
    for dir in [Some(layout.bin().as_path()), marker.parent()]
        .into_iter()
        .flatten()
    {
        tokio::fs::create_dir_all(dir)
            .await
            .map_err(|e| e.to_string())?;
    }
    tokio::fs::write(&marker, b"")
        .await
        .map_err(|e| e.to_string())?;
    match kind {
        ServerKind::Python => install_python(layout, packages, progress).await,
        ServerKind::Scala => install_scala(layout, progress).await,
    }?;
    tokio::fs::remove_file(marker)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_step_reports_the_error_lines_after_a_line_that_is_not_utf8() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", r"printf 'bad \377 byte\nthe reason\n' >&2; exit 1"]);
        let error = run_step(&mut command, &|_| {}).await.unwrap_err();
        assert!(error.contains("the reason"), "{error}");
    }

    #[tokio::test]
    async fn a_program_has_its_name_only_when_it_is_complete_and_executable() {
        let dir = std::env::temp_dir().join(format!("cd-lsp-unpack-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (source, program) = (dir.join("tool.download"), dir.join("tool"));
        let archive = dir.join("tool.download.gz");
        std::fs::write(&source, "#!/bin/sh\necho works\n").unwrap();
        run_step(Command::new("/usr/bin/gzip").arg(&source), &|_| {})
            .await
            .unwrap();
        let bytes = std::fs::read(&archive).unwrap();

        std::fs::write(&archive, &bytes[..bytes.len() / 2]).unwrap();
        assert!(unpack_program(&archive, &program, &|_| {}).await.is_err());
        assert!(!program.exists());

        std::fs::write(&archive, &bytes).unwrap();
        unpack_program(&archive, &program, &|_| {}).await.unwrap();
        assert_eq!(
            run_step(&mut Command::new(&program), &|_| {})
                .await
                .unwrap(),
            "works\n"
        );
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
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
    fn a_checksum_matches_only_the_pinned_value() {
        let output = "e419bf07  /tmp/uv.tar.gz\n";
        assert!(sha256_matches(output, "e419bf07"));
        assert!(!sha256_matches(output, "153e0319"));
        assert!(!sha256_matches("", "e419bf07"));
    }
}
