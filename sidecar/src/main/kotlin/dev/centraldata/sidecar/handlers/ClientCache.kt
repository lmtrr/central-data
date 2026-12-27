package dev.centraldata.sidecar.handlers

import java.util.concurrent.ConcurrentHashMap

/**
 * Keeps one client with its open connections for each key. The JDK closes a connection after 30 s without a request, but
 * its timer stops while the computer sleeps. Then a request on a lost connection waits for its timeout, so a new client
 * opens new connections.
 */
internal class ClientCache<T : Any>(private val newWatch: () -> SleepWatch = { SleepWatch() }) {
    private inner class Entry(val client: T) {
        val watch = newWatch()

        fun use(): T {
            watch.restart()
            return client
        }
    }

    private val entries = ConcurrentHashMap<String, Entry>()

    /** [create] gets the client that the new one replaces. */
    fun get(key: String, create: (T?) -> T): T = entries.compute(key) { _, entry ->
        entry?.takeUnless { it.watch.hasSlept() } ?: Entry(create(entry?.client))
    }!!.use()
}
