package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use.

enum class TaskStatus(override val text: String) : DisplayableStatus {
  GET_RESULT("Get result"),
  RUNNING("Running"),
  FAILED("Failed"),
  KILLED("Killed"),
  SUCCESS("Success"),
  UNKNOWN("Unknown")
}
