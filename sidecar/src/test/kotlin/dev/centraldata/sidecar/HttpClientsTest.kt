package dev.centraldata.sidecar

import dev.centraldata.sidecar.handlers.ClientCache
import dev.centraldata.sidecar.handlers.SleepWatch
import dev.centraldata.sidecar.handlers.httpClientFor
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.net.URI
import java.net.http.HttpClient
import java.time.Duration

class HttpClientsTest {
    @Test
    fun `a client from before the sleep of the computer is not used again`() {
        var time = Duration.ZERO
        var uptime = Duration.ZERO
        val cache = ClientCache<String> { SleepWatch(clock = { time.toMillis() }, uptime = { uptime.toNanos() }) }
        fun client() = cache.get("key") { old -> if (old == null) "first" else "after $old" }

        client()
        time += Duration.ofHours(1)
        uptime += Duration.ofHours(1)
        assertEquals("first", client())
        time += Duration.ofHours(8)
        assertEquals("after first", client())
        assertEquals("after first", client())
    }

    @Test
    fun `requests over HTTPS do not share one connection`() =
        assertEquals(HttpClient.Version.HTTP_1_1, httpClientFor(null, URI("https://history.example")).version())
}
