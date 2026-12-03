# Upstream source

- Repository: https://github.com/JetBrains/intellij-obsolete-plugins
- Folder: `bigdatatools`
- Commit: 07887c0596764e16977fd4570c2234bfc81dde49
- License: Apache-2.0

This directory is an unmodified copy of the upstream folder.
It is kept for reference only. It is not built.
The upstream code depends on the closed IntelliJ plugin
`com.intellij.bigdatatools.core` and on IntelliJ Ultimate,
so it cannot be compiled on its own.

Files that are free of IDE dependencies and are used by the sidecar
were copied into `sidecar/src/main/kotlin` under their original packages:
the YARN ResourceManager `dao` package (77 files) from hadoop-monitoring
and the `data` model package (20 files) from spark-monitoring.
Three copies are modified. Each carries a
"Modified by Central Data contributors" line under the package clause,
as required by Apache-2.0 section 4b.
