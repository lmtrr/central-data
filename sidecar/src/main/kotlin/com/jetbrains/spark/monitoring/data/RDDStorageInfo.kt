package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: only the fields that the app shows, without IDE code.

data class RDDStorageInfo(
  val id: Int,
  val name: String,
  val numPartitions: Int,
  val numCachedPartitions: Int,
  val storageLevel: String,
  val memoryUsed: Long,
  val diskUsed: Long
)
