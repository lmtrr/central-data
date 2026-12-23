package dev.centraldata.sidecar

import dev.centraldata.sidecar.handlers.ZeppelinCredentials
import dev.centraldata.sidecar.handlers.ZeppelinLoginRefusedException
import dev.centraldata.sidecar.handlers.ZeppelinLogins
import java.net.http.HttpClient
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TestTimeSource
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test

class ZeppelinLoginsTest {
    private val time = TestTimeSource()
    private val logins = ZeppelinLogins(time)
    private val client = HttpClient.newHttpClient()
    private val credentials = ZeppelinCredentials("session", "dev", "old")
    private var sent = 0

    private fun refuse(ignoresRefusal: Boolean = false) {
        assertThrows(ZeppelinLoginRefusedException::class.java) {
            logins.login(credentials, client, ignoresRefusal) {
                sent++
                throw ZeppelinLoginRefusedException("dev")
            }
        }
    }

    private fun succeed(ignoresRefusal: Boolean = false) = logins.login(credentials, client, ignoresRefusal) { sent++ }

    @Test
    fun `a refused password goes out again after the memory ends`() {
        refuse()
        time += ZeppelinLogins.REFUSAL_MEMORY - 1.seconds
        refuse()
        assertEquals(1, sent)
        time += 1.seconds
        refuse()
        assertEquals(2, sent)
    }

    @Test
    fun `a successful login removes the memory of the refusal`() {
        refuse()
        succeed(ignoresRefusal = true)
        succeed()
        assertEquals(3, sent)
    }

    @Test
    fun `a failure that is not a refusal lets the next request try again`() {
        assertThrows(IllegalStateException::class.java) {
            logins.login(credentials, client, false) { throw IllegalStateException("timeout") }
        }
        succeed()
        assertEquals(1, sent)
    }

    @Test
    fun `an interrupted login releases the requests that wait for it`() {
        val pool = Executors.newFixedThreadPool(2)
        val started = CountDownLatch(1)
        try {
            val owner = pool.submit(Callable {
                logins.login(credentials, client, false) {
                    started.countDown()
                    Thread.sleep(TimeUnit.MINUTES.toMillis(1))
                }
            })
            started.await()
            val waiterThread = java.util.concurrent.CompletableFuture<Thread>()
            val waiter = pool.submit(Callable {
                waiterThread.complete(Thread.currentThread())
                logins.login(credentials, client, false) { sent++ }
            })
            while (waiterThread.get().state != Thread.State.WAITING) Thread.sleep(1)
            owner.cancel(true)
            assertThrows(ExecutionException::class.java) { waiter.get(5, TimeUnit.SECONDS) }
            assertEquals(0, sent)
            succeed()
        } finally {
            pool.shutdownNow()
        }
    }
}
