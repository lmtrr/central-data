package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use; added the description; fixed the JSON property order.

import com.fasterxml.jackson.annotation.JsonAlias
import com.fasterxml.jackson.annotation.JsonPropertyOrder
import java.util.Date

// The JVM does not guarantee the order of the computed getters, so the order must be explicit.
@JsonPropertyOrder(alphabetic = true)
data class JobData(
  @JsonAlias("jobId") val id: Int,
  val name: String,
  val description: String = "",
  val submissionTime: Date? = null,
  var completionTime: Date? = null,
  val stageIds: List<Int> = emptyList(),
  val jobGroup: String = "",
  val numTasks: Int = 0,
  val numActiveTasks: Int = 0,
  val numCompletedTasks: Int = 0,
  val numSkippedTasks: Int = 0,
  val numFailedTasks: Int = 0,
  val numKilledTasks: Int = 0,
  val numCompletedIndices: Int = 0,
  val numActiveStages: Int = 0,
  val numCompletedStages: Int = 0,
  val numSkippedStages: Int = 0,
  val numFailedStages: Int = 0,
  val killedTasksSummary: Map<String, Int> = mapOf(),
  var status: JobExecutionStatus = JobExecutionStatus.UNKNOWN
) {
  val totalStages: Int get() = numCompletedStages + numActiveStages + numSkippedStages + numFailedStages
  val totalTasks: Int get() = numCompletedTasks + numActiveTasks + numFailedTasks + numKilledTasks
}
