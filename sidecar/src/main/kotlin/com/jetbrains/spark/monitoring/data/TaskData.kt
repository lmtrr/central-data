package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: only the fields that the app shows, without IDE code. A status is a plain text, because a server can have other values.

import com.fasterxml.jackson.annotation.JsonAlias
import java.util.*

data class TaskData(
  @JsonAlias("taskId") val id: Long,
  val index: Int,
  val attempt: Int = -1,
  val launchTime: Date? = null,
  val executorId: String = "",
  val host: String = "",
  @JsonAlias("taskLocality") val locality: String? = null,
  val speculative: Boolean = false,
  val duration: Long = 0,
  val status: String = "UNKNOWN",
  val errorMessage: String? = null,
  val taskMetrics: TaskMetrics? = null
)
