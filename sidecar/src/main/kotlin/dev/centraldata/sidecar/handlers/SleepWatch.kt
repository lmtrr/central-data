package dev.centraldata.sidecar.handlers

import java.time.Duration

private val MAX_SLEEP: Duration = Duration.ofSeconds(30)

/**
 * Tells if the computer slept since the last [restart]. During a sleep, a server or a firewall can drop connections
 * without a message.
 *
 * @param clock The time in milliseconds, which includes the sleep.
 * @param uptime The time in nanoseconds without the sleep.
 */
internal class SleepWatch(
    private val clock: () -> Long = System::currentTimeMillis,
    private val uptime: () -> Long = System::nanoTime,
) {
    @Volatile private var start = now()

    private fun now() = Duration.ofMillis(clock()) to Duration.ofNanos(uptime())

    fun hasSlept(): Boolean {
        val (time, up) = now()
        return (time - start.first) - (up - start.second) > MAX_SLEEP
    }

    fun restart() {
        start = now()
    }
}
