package dev.centraldata.sidecar.handlers

import java.net.http.HttpClient
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeMark
import kotlin.time.TimeSource

internal class ZeppelinLoginRefusedException(user: String) : RuntimeException(
    "Zeppelin refused the login of $user. Check the user name and the password in the connection settings. " +
        "Use Test connection to try the same password again.")

/** Zeppelin accepted the login, but it refused the request. */
internal class ZeppelinPermissionException(user: String, refusal: HttpStatusException) :
    HttpStatusException(refusal.status, refusal.uri) {
    override val message = "The Zeppelin user \"$user\" does not have permission for this. " +
        "An administrator of Zeppelin can give the permission."
}

internal data class ZeppelinCredentials(val refusalKey: String, val user: String, val password: String) {
    override fun toString(): String = "ZeppelinCredentials($refusalKey)"
}

/** A company directory can lock an account after some wrong passwords, so a refused password must not go out again and again. */
internal class ZeppelinLogins(private val timeSource: TimeSource = TimeSource.Monotonic) {
    // The cookies of a login belong to the client and its replacements, so a request with another client cannot use that login.
    private data class Attempt(val credentials: ZeppelinCredentials, val client: HttpClient)

    private val running = mutableMapOf<Attempt, CompletableFuture<Unit>>()
    private val refusalEnds = mutableMapOf<ZeppelinCredentials, TimeMark>()

    /** Runs [send], or waits for the same login of another request. [send] throws [ZeppelinLoginRefusedException] for a refusal. */
    fun login(credentials: ZeppelinCredentials, client: HttpClient, ignoresRefusal: Boolean, send: () -> Unit) {
        val attempt = Attempt(credentials, client)
        val own = CompletableFuture<Unit>()
        val other = join(attempt, own, ignoresRefusal)
        if (other != null) return await(other)
        val result = runCatching(send)
        finish(attempt, result)
        result.fold(own::complete, own::completeExceptionally)
        result.getOrThrow()
    }

    @Synchronized
    private fun join(attempt: Attempt, own: CompletableFuture<Unit>, ignoresRefusal: Boolean): CompletableFuture<Unit>? {
        refusalEnds.values.removeIf { it.hasPassedNow() }
        if (!ignoresRefusal && attempt.credentials in refusalEnds) {
            throw ZeppelinLoginRefusedException(attempt.credentials.user)
        }
        return running.putIfAbsent(attempt, own)
    }

    // One lock for the two maps: a request that does not find the running login must find its refusal.
    @Synchronized
    private fun finish(attempt: Attempt, result: Result<Unit>) {
        running.remove(attempt)
        if (result.isSuccess) refusalEnds.remove(attempt.credentials)
        if (result.exceptionOrNull() is ZeppelinLoginRefusedException) {
            refusalEnds[attempt.credentials] = timeSource.markNow() + REFUSAL_MEMORY
        }
    }

    private fun await(login: CompletableFuture<Unit>) {
        try {
            login.get()
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    companion object {
        val REFUSAL_MEMORY = 10.minutes
    }
}
