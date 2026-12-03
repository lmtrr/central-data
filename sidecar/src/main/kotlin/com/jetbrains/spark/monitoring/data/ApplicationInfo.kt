package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: removed RemoteInfo interface so the model compiles outside the IDE.

data class ApplicationInfo(val id: String, val name: String, val attempts: List<ApplicationAttemptInfo>)
