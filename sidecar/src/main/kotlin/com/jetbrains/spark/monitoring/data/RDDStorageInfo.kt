package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use.

data class RDDStorageInfo(
  val id: Int,
  val name: String,
  val numPartitions: Int,
  val numCachedPartitions: Int,
  val storageLevel: String,
  val memoryUsed: Long,
  val diskUsed: Long,
  val dataDistribution: List<RDDDataDistribution> = emptyList(),
  val partitions: List<RDDPartitionInfo> = emptyList()
)
