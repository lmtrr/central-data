package dev.centraldata.sidecar.handlers

import java.util.concurrent.ConcurrentHashMap

// The JDK closes a connection after 30 s without a request, so a new client loses no connection after this time.
private const val UNUSED_TIME_MS = 60_000L

/**
 * Keeps one client with its open connections for each key.
 *
 * The network can lose the connections without a message, for example during the sleep of the computer. The timers of the
 * JDK stop during the sleep, and a request that times out does not close an HTTP/2 connection. So all later requests
 * would use the lost connection. A new client opens new connections.
 */
internal class ClientCache<T : Any>(private val clock: () -> Long = System::currentTimeMillis) {
    private class Entry<T>(val client: T, @Volatile var usedAt: Long, @Volatile var isLost: Boolean = false)

    private val entries = ConcurrentHashMap<String, Entry<T>>()

    /** [create] gets the client that the new one replaces. */
    fun get(key: String, create: (T?) -> T): T = entries.compute(key) { _, entry ->
        val now = clock()
        if (entry == null || entry.isLost || now - entry.usedAt > UNUSED_TIME_MS) Entry(create(entry?.client), now)
        else entry.also { it.usedAt = now }
    }!!.client

    /** The next request gets a new client. The requests that run now keep [client]. */
    fun replace(client: T) {
        entries.values.find { it.client === client }?.isLost = true
    }
}
