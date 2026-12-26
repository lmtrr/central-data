package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: only the fields that the app shows, without IDE code. A status is a plain text, because a server can have other values.

import com.fasterxml.jackson.annotation.JsonAlias
import java.util.*

data class StageData(
  @JsonAlias("stageId") val id: Int,
  val name: String,
  val status: String,
  val attemptId: Int = 0,
  val numTasks: Int = 0,
  val numCompleteTasks: Int = 0,
  val numFailedTasks: Int = 0,
  val executorRunTime: Long = 0,
  val executorCpuTime: Long = 0,
  val jvmGcTime: Long = 0,
  val shuffleFetchWaitTime: Long = 0,
  val shuffleWriteTime: Long = 0,
  val submissionTime: Date? = null,
  val firstTaskLaunchedTime: Date? = null,
  val completionTime: Date? = null,
  val inputBytes: Long = 0,
  val outputBytes: Long = 0,
  val shuffleReadBytes: Long = 0,
  val shuffleWriteBytes: Long = 0,
  val memoryBytesSpilled: Long = 0,
  val diskBytesSpilled: Long = 0,
  val failureReason: String = "",
  val description: String = "",
  val schedulingPool: String = ""
)
