package com.jetbrains.hadoop.monitoring.rest.resourcemanager.dao
// Modified by Central Data contributors: replaced HadoopMessagesBundle lookups with the bundle's English literals so the enum compiles outside the IDE.

import org.jetbrains.annotations.Nls

enum class YarnApplicationState(@Nls val text: String) {
  /** Application which was just created. */
  NEW("New"),

  /** Application which is being saved. */
  NEW_SAVING("New Saving"),

  /** Application which has been submitted. */
  SUBMITTED("Submitted"),

  /** Application has been accepted by the scheduler. */
  ACCEPTED("Accepted"),

  /** Application which is currently running. */
  RUNNING("Running"),

  /**Application which finished successfully. */
  FINISHED("Finished"),

  /** Application which failed. */
  FAILED("Failed"),

  /** Application which was terminated by a user or admin. */
  KILLED("Killed"),
}
