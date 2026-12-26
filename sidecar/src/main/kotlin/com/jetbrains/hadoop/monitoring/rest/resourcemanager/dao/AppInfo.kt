package com.jetbrains.hadoop.monitoring.rest.resourcemanager.dao
// Modified by Central Data contributors: only the fields that the app shows, without IDE code. A status is a plain text, because a server can have other values.

data class AppInfo(
  val id: String = "",
  val user: String? = null,
  val name: String? = null,
  val queue: String? = null,
  val state: String? = null,
  val finalStatus: String? = null,
  val progress: Float = 0f,
  val trackingUrl: String? = null,
  val diagnostics: String? = null,
  val applicationType: String? = null,
  val startedTime: Long = 0,
  val finishedTime: Long = 0,
  val elapsedTime: Long = 0,
  val amHostHttpAddress: String? = null,
  val allocatedMB: Long = 0,
  val allocatedVCores: Long = 0,
  val runningContainers: Int = 0,
  val memorySeconds: Long = 0,
  val vcoreSeconds: Long = 0)
