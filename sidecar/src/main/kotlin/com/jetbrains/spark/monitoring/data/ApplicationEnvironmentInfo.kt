package com.jetbrains.spark.monitoring.data
// Modified by Central Data contributors: stripped IDE renderers, RemoteInfo, message-bundle fields and moshi annotations for standalone use.

data class ApplicationEnvironmentInfo(
  val runtime: RuntimeInfo,
  val sparkProperties: List<List<String>>, // array of [key, value]
  val hadoopProperties: List<List<String>> = emptyList(),
  val systemProperties: List<List<String>> = emptyList(),
  val metricsProperties: List<List<String>> = emptyList(),
  val classpathEntries: List<List<String>> = emptyList()
)
