package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: only the fields that the app shows, without IDE code.

import com.fasterxml.jackson.annotation.JsonAlias

data class ExecutorSummary(
  val id: String,
  @JsonAlias("hostPort") val address: String,
  @JsonAlias("isActive") val active: Boolean,
  val memoryUsed: Long = 0,
  val maxMemory: Long = 0,
  val diskUsed: Long = 0,
  val totalCores: Int = 0,
  val activeTasks: Int = 0,
  val failedTasks: Int = 0,
  val completedTasks: Int = 0,
  val totalTasks: Int = 0,
  val totalDuration: Long = 0,
  val totalGCTime: Long = 0,
  val totalInputBytes: Long = 0,
  val totalShuffleRead: Long = 0,
  val totalShuffleWrite: Long = 0,
  val removeReason: String? = null,
  val executorLogs: Map<String, String> = emptyMap()
)
