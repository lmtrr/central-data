package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use.

data class RDDPartitionInfo(
  val blockName: String,
  val storageLevel: String,
  val memoryUsed: Long,
  val diskUsed: Long,
  val executors: List<String>
)
