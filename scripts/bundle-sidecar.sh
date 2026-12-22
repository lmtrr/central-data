#!/bin/bash
# Build the sidecar fat jar and a trimmed JRE, then stage them in sidecar/build/dist.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIDECAR="$ROOT/sidecar"
DIST="$SIDECAR/build/dist"
JAR_NAME="central-data-sidecar-all.jar"

if [ -z "${JAVA_HOME:-}" ]; then
  for candidate in /opt/homebrew/opt/openjdk@21 /usr/local/opt/openjdk@21; do
    if [ -x "$candidate/bin/java" ]; then
      JAVA_HOME="$candidate"
      break
    fi
  done
fi
if [ -z "${JAVA_HOME:-}" ] && [ -x /usr/libexec/java_home ]; then
  JAVA_HOME="$(/usr/libexec/java_home -v 21 2>/dev/null || true)"
fi
if [ -z "${JAVA_HOME:-}" ]; then
  echo "JAVA_HOME is not set and no JDK 21 was found" >&2
  exit 1
fi
export JAVA_HOME

cd "$SIDECAR"
./gradlew fatJar

rm -rf "$DIST"
mkdir -p "$DIST"
cp "build/libs/$JAR_NAME" "$DIST/"

# jdeps cannot see classes that are loaded by reflection. Hadoop loads its login classes from jdk.security.auth.
MINIMUM_MODULES="java.base,java.desktop,java.instrument,java.management,java.management.rmi,java.naming,java.net.http,java.prefs,java.rmi,java.scripting,java.security.jgss,java.security.sasl,java.sql,java.transaction.xa,java.xml,jdk.crypto.ec,jdk.jdi,jdk.security.auth,jdk.unsupported,jdk.zipfs"
DETECTED="$("$JAVA_HOME/bin/jdeps" --ignore-missing-deps --print-module-deps --multi-release base "$DIST/$JAR_NAME" 2>/dev/null || true)"
if [ -z "$DETECTED" ]; then
  MODULES="$MINIMUM_MODULES"
else
  MODULES=$(printf '%s\n%s\n' "$DETECTED" "$MINIMUM_MODULES" | tr ',' '\n' | sort -u | paste -sd, -)
fi
echo "JRE modules: $MODULES"
"$JAVA_HOME/bin/jlink" \
  --add-modules "$MODULES" \
  --strip-debug \
  --no-header-files \
  --no-man-pages \
  --compress=zip-6 \
  --output "$DIST/jre"
# jlink marks files read-only; make them writable so incremental copies succeed
chmod -R u+w "$DIST/jre"
echo "Sidecar dist staged at $DIST"
