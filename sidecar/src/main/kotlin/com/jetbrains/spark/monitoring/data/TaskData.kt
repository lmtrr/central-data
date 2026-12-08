package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use.

import com.fasterxml.jackson.annotation.JsonAlias
import java.util.Date

data class TaskData(
  @JsonAlias("taskId") val id: Long,
  val index: Int,
  val attempt: Int = -1,
  val launchTime: Date? = null,
  val resultFetchStart: Date? = null,
  val executorId: String = "",
  val host: String = "",
  @JsonAlias("taskLocality") val locality: TaskLocality? = null,
  val speculative: Boolean = false,
  val accumulatorUpdates: List<AccumulableInfo> = emptyList(),
  var duration: Long = 0,
  var status: TaskStatus = TaskStatus.UNKNOWN,
  val errorMessage: String? = null,
  val taskMetrics: TaskMetrics? = null,
  val executorLogs: Map<String, String> = emptyMap(),
  val schedulerDelay: Long = 0,
  val gettingResultTime: Long = 0
)
