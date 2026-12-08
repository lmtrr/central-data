package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use.

import com.fasterxml.jackson.annotation.JsonAlias
import java.util.Date

data class ExecutorSummary(
  val id: String,
  @JsonAlias("hostPort") val address: String,
  @JsonAlias("isActive") var active: Boolean,
  @JsonAlias("isBlacklisted") var blacklisted: Boolean = false,
  val rddBlocks: Long = 0,
  val memoryUsed: Long = 0,
  val diskUsed: Long = 0,
  val totalCores: Int = 0,
  val maxTasks: Int = 0,
  val activeTasks: Int = 0,
  val failedTasks: Int = 0,
  val completedTasks: Int = 0,
  val totalTasks: Int = 0,
  val totalDuration: Long = 0,
  val totalGCTime: Long = 0,
  val totalInputBytes: Long = 0,
  val totalShuffleRead: Long = 0,
  val totalShuffleWrite: Long = 0,
  val maxMemory: Long = 0,
  val addTime: Date? = null,
  val removeTime: Date? = null,
  val removeReason: String? = null,
  val executorLogs: Map<String, String> = mapOf(),
  val memoryMetrics: MemoryMetrics? = null,
  val blacklistedInStages: List<Int> = emptyList(),
  val attributes: Map<String, String> = mapOf(),
  val resources: Map<String, ResourceInformation> = mapOf(),
  val resourceProfileId: Int = 0
)
