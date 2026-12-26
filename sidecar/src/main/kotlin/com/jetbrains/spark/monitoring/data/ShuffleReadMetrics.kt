package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: only the fields that the app shows, without IDE code.

data class ShuffleReadMetrics(
  val remoteBytesRead: Long = 0,
  val localBytesRead: Long = 0
)
