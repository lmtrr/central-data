# Commands

The JDK is at `/opt/homebrew/opt/openjdk@21`. Export it before JVM work.

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@21
```

## Sidecar

```sh
cd sidecar
./gradlew build        # compile, test, fat jar
./gradlew test         # tests only
./gradlew fatJar       # fat jar only
```

The fat jar is `sidecar/build/libs/central-data-sidecar-all.jar`.

Smoke test:

```sh
printf '{"jsonrpc":"2.0","id":1,"method":"system.ping","params":{}}\n' \
  | java -jar sidecar/build/libs/central-data-sidecar-all.jar
```

## Rust shell

```sh
cd src-tauri
cargo test
cargo clippy -- -D warnings
```

## Frontend

```sh
npm install
npm run build          # tsc + vite
npm run dev            # vite dev server on port 1420
```

## Full app

```sh
npm run sidecar:dist   # fat jar + jlink JRE into sidecar/build/dist
npm run tauri dev
npm run tauri build -- --debug --bundles app
```

## Rules

- The sidecar writes JSON-RPC responses to stdout only.
- All logs go to stderr.
- Do not add methods to the UI without a sidecar handler.
- Copied upstream files keep their package names.
- Each modified upstream file has a "Modified by Central Data contributors" line.
