package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use.

enum class StageStatus(override val text: String) : DisplayableStatus {
  ACTIVE("Active"),
  COMPLETE("Complete"),
  PENDING("Pending"),
  FAILED("Failed"),
  SKIPPED("Skipped")
}
