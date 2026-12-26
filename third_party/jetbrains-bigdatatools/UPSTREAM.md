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

Some small data classes were copied into `sidecar/src/main/kotlin` under their original packages:
from the YARN ResourceManager `dao` package of hadoop-monitoring
and from the `data` package of spark-monitoring.
The copies hold only the fields that the app uses.
Each modified copy carries a "Modified by Central Data contributors" line under the package clause,
as required by Apache-2.0 section 4b.
