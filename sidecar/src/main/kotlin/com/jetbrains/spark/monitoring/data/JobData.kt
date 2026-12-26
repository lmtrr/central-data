package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: only the fields that the app shows, without IDE code. A status is a plain text, because a server can have other values. Added the description.

import com.fasterxml.jackson.annotation.JsonAlias
import java.util.*

data class JobData(
  @JsonAlias("jobId") val id: Int,
  val name: String,
  val description: String = "",
  val submissionTime: Date? = null,
  val completionTime: Date? = null,
  val stageIds: List<Int> = emptyList(),
  val jobGroup: String = "",
  val numTasks: Int = 0,
  val numCompletedTasks: Int = 0,
  val numSkippedTasks: Int = 0,
  val status: String = "UNKNOWN"
)
