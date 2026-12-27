package dev.centraldata.sidecar.handlers

import java.time.Duration
import java.util.concurrent.ConcurrentHashMap

// The JDK closes a connection after 30 s without a request, but its timer stops while the computer sleeps.
private val MAX_SLEEP: Duration = Duration.ofSeconds(30)

/**
 * Keeps one client with its open connections for each key. After a sleep of the computer, a server or a firewall can have
 * dropped the connections without a message. Then a request waits for its timeout, so a new client opens new connections.
 *
 * @param clock The time in milliseconds, which includes the sleep.
 * @param uptime The time in nanoseconds without the sleep.
 */
internal class ClientCache<T : Any>(
    private val clock: () -> Long = System::currentTimeMillis,
    private val uptime: () -> Long = System::nanoTime,
) {
    private inner class Entry(val client: T) {
        @Volatile private var usedAt = now()

        private fun now() = Duration.ofMillis(clock()) to Duration.ofNanos(uptime())

        fun hasSlept(): Boolean {
            val (time, up) = now()
            return (time - usedAt.first) - (up - usedAt.second) > MAX_SLEEP
        }

        fun use(): T {
            usedAt = now()
            return client
        }
    }

    private val entries = ConcurrentHashMap<String, Entry>()

    /** [create] gets the client that the new one replaces. */
    fun get(key: String, create: (T?) -> T): T = entries.compute(key) { _, entry ->
        entry?.takeUnless { it.hasSlept() } ?: Entry(create(entry?.client))
    }!!.use()
}
