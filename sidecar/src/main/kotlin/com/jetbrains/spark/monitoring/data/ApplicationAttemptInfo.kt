package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: only the fields that the app uses.

import java.util.Date

data class ApplicationAttemptInfo(
  val attemptId: String? = "",
  val startTime: Date? = null,
  val endTime: Date? = null,
  val lastUpdated: Date? = null,
  val duration: Long? = 0L,
  val sparkUser: String = "",
  val completed: Boolean = false,
  val endTimeEpoch: Long = 0L,
  val appSparkVersion: String = ""
)
