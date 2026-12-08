# Central Data

Central Data is a macOS desktop app for looking into big-data services.
It can preview local files and query remote services.

## Architecture

The app has three parts.

- A SolidJS frontend in `src/`. It is built with Vite and TypeScript.
- A Tauri v2 shell in `src-tauri/`. It is written in Rust.
- A Kotlin JVM sidecar in `sidecar/`. It runs the heavy data connectors.

The Rust shell starts the sidecar as a child process.
They talk over stdin and stdout.
The protocol is newline-delimited JSON-RPC 2.0.
One request is one line. One response is one line.
Logs go to stderr only.

The frontend calls the Rust command `sidecar_call`.
Rust adds a request id, writes the line, and matches the response by id.
Requests can run at the same time.

The sidecar is packaged as a fat jar with a trimmed JRE made by `jlink`.
Both are copied into the app bundle under `Resources/sidecar/`.

## Supported methods

| Method | Description |
| --- | --- |
| `system.ping` | Sidecar and Java versions |
| `file.preview` | Preview parquet, avro, orc, or csv files |
| `spark.applications` | List applications from a Spark History Server |
| `yarn.applications` | List applications from a YARN ResourceManager |
| `yarn.metrics`, `yarn.nodes`, `yarn.scheduler` | Cluster metrics, nodes, and queues from a YARN ResourceManager |
| `hdfs.list`, `hdfs.status`, `hdfs.summary` | Browse HDFS through WebHDFS |
| `hdfs.read`, `hdfs.preview`, `hdfs.download` | Read, preview, and download HDFS files |
| `hive.databases` | List databases from a Hive Metastore |
| `hive.tables` | List tables in a Hive database |
| `kafka.topics` | List topics and partition counts |
| `s3.list` | List objects in an S3 bucket, MinIO supported |
| `cloud.*` | Reserved. Returns not implemented |

## Development setup

You need these tools.

- JDK 21, for example `brew install openjdk@21`
- Rust and Cargo
- Node.js and npm

Useful commands.

```sh
npm install
export JAVA_HOME=/opt/homebrew/opt/openjdk@21
npm run sidecar:build      # build the sidecar fat jar
npm run tauri dev          # run the app in dev mode
npm run tauri build        # build the .app bundle
```

More commands are in `AGENTS.md`.

## Attribution

Parts of the sidecar come from JetBrains Big Data Tools.
See `third_party/jetbrains-bigdatatools/UPSTREAM.md` for details.
The upstream code is Apache-2.0 licensed.
Modified copies are marked in the file headers.
