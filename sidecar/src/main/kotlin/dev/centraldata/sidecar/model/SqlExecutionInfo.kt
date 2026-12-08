package dev.centraldata.sidecar.model

import java.util.Date

data class SqlExecutionInfo(
  val id: Long,
  val status: String = "",
  val description: String = "",
  val submissionTime: Date? = null,
  val duration: Long = 0,
  val runningJobIds: List<Long> = emptyList(),
  val successJobIds: List<Long> = emptyList(),
  val failedJobIds: List<Long> = emptyList()
)
