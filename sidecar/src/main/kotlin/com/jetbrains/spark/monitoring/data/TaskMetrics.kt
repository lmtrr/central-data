package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: only the fields that the app shows, without IDE code.

data class TaskMetrics(
  val inputMetrics: InputMetrics? = null,
  val shuffleReadMetrics: ShuffleReadMetrics? = null
)
