# Commands

JVM work needs JDK 21. Export its location first.

```sh
export JAVA_HOME=$(/usr/libexec/java_home -v 21)   # a JDK that macOS knows
export JAVA_HOME=/opt/homebrew/opt/openjdk@21      # or the Homebrew JDK
```

## Sidecar

```sh
cd sidecar
./gradlew build        # compile, test, fat jar
./gradlew test         # tests only
./gradlew fatJar       # fat jar only
./gradlew test -Dgolden.update=true --tests '*GoldenOutputTest'   # write the golden outputs again
```

The fat jar is `sidecar/build/libs/central-data-sidecar-all.jar`.
A dev build of the app (`npm run tauri dev`) starts this jar. A release build starts the copy from `npm run sidecar:dist`.
After a sidecar change, run `./gradlew fatJar` and restart the app.

Smoke test:

```sh
printf '{"jsonrpc":"2.0","id":1,"method":"system.ping","params":{}}\n' \
  | java -jar sidecar/build/libs/central-data-sidecar-all.jar
```

## Rust shell

```sh
npm run sidecar:dist   # one time on a new clone. The build stops when sidecar/build/dist is missing
cd src-tauri
cargo test
cargo clippy -- -D warnings
```

## Frontend

```sh
npm install
npm run build          # tsc + vite
npm test               # vitest
npx tsc --noEmit       # type check only
npm run dev            # vite dev server on port 1420
```

## Full app

```sh
npm run sidecar:dist   # fat jar + jlink JRE into sidecar/build/dist
npm run tauri dev
npm run tauri build -- --debug --bundles app
```

Release build. On macOS 27.0.1 with the Command Line Tools, `strip` makes proc-macro libraries that `dyld` does not load ("mis-aligned LINKEDIT string pool").
The build then stops with "can't find crate" errors. Set `CARGO_PROFILE_RELEASE_STRIP=none` to prevent this.

```sh
CARGO_PROFILE_RELEASE_STRIP=none npm run tauri build
ditto "src-tauri/target/release/bundle/macos/Central Data.app" "/Applications/Central Data.app"
```

Smoke test of the bundled runtime. Gradle tests use the full JDK, so they do not find a module that is missing from the jlink image.
Use a Parquet or ORC file, because these formats need the Hadoop login classes.

```sh
printf '{"jsonrpc":"2.0","id":1,"method":"file.preview","params":{"path":"/path/to/file.parquet"}}\n' \
  | sidecar/build/dist/jre/bin/java -jar sidecar/build/dist/central-data-sidecar-all.jar
```

## Zeppelin

Run `npx vitest run src/lsp src/zeppelin` for the notebook protocol tests.
Run `./gradlew test --tests '*ZeppelinLiveTest'` in `sidecar` for the WebSocket tests.
The sidecar handles `zeppelin.live.open`, `zeppelin.live.complete`, and `zeppelin.live.close`.
Rust forwards `zeppelin.live.event` notifications through `sidecar-notification`.

Use **More > Language servers** in a desktop notebook to test installation.
The Tauri commands are `lsp_status`, `lsp_install`, `lsp_start`, `lsp_send`, `lsp_write_file`, and `lsp_stop`.
Python uses uv and basedpyright. Scala uses Coursier, JDK 21, Scala CLI, and Metals.
Keep the Scala workspace in the app cache. Scala CLI can lose the build target in paths with spaces.
For a smoke test, define `df` in one cell and request completion on `df.sel` in the next cell of the same language.

## Rules

- The sidecar writes only JSON-RPC responses and notifications to stdout.
- All logs go to stderr. Warnings and errors also go to `~/Library/Logs/dev.centraldata.desktop/`.
- `RUST_LOG` accepts one level only, for example `RUST_LOG=debug`.
- `src-tauri/tauri.conf.json` has a Content Security Policy. Check a release build after you add a library that loads scripts, workers or WebAssembly.
- CI (`.github/workflows/ci.yml`) runs the frontend, sidecar and shell checks on each push to `main`.
- Do not add methods to the UI without a sidecar handler.
- Copied upstream files keep their package names.
- Each modified upstream file has a "Modified by Central Data contributors" line.
