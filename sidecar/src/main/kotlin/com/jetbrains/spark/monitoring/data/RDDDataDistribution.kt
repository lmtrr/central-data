package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use.

data class RDDDataDistribution(
  val address: String,
  val memoryUsed: Long,
  val memoryRemaining: Long,
  val diskUsed: Long,
  val onHeapMemoryUsed: Long? = null,
  val offHeapMemoryUsed: Long? = null,
  val onHeapMemoryRemaining: Long? = null,
  val offHeapMemoryRemaining: Long? = null
)
