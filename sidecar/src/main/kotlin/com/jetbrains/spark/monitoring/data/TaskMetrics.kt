package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use.

data class TaskMetrics(
  val executorDeserializeTime: Long = 0,
  val executorDeserializeCpuTime: Long = 0,
  val executorRunTime: Long = 0,
  val executorCpuTime: Long = 0,
  val resultSize: Long = 0,
  val jvmGcTime: Long = 0,
  val resultSerializationTime: Long = 0,
  val memoryBytesSpilled: Long = 0,
  val diskBytesSpilled: Long = 0,
  val peakExecutionMemory: Long = -1,
  val inputMetrics: InputMetrics? = null,
  val outputMetrics: OutputMetrics? = null,
  val shuffleReadMetrics: ShuffleReadMetrics? = null,
  val shuffleWriteMetrics: ShuffleWriteMetrics? = null
)
