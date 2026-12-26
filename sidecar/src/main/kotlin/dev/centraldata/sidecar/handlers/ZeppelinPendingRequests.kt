package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

internal const val CLOSED_CONNECTION = "The live connection to Zeppelin is closed"
private val MAX_REQUEST_AGE_NANOS = TimeUnit.SECONDS.toNanos(30)

// Zeppelin reads each number as a double, so it returns 2 as 2.0.
private val SAME_VALUE = Comparator<JsonNode> { a, b ->
    when {
        a.isNumber && b.isNumber -> a.doubleValue().compareTo(b.doubleValue())
        a == b -> 0
        else -> 1
    }
}

/** Only a completion has a paragraph id. Only a change of the note forms has params. */
internal class ZeppelinRequest(val replyOp: String, val paragraphId: String? = null, val noteParams: ObjectNode? = null) {
    val answer = CompletableFuture<JsonNode>()
    private val createdAt = System.nanoTime()

    fun isExpired() = System.nanoTime() - createdAt > MAX_REQUEST_AGE_NANOS
}

/** The requests without a reply, oldest first. */
internal class ZeppelinPendingRequests(private val mapper: ObjectMapper) {
    private val requests = mutableListOf<ZeppelinRequest>()

    @Synchronized
    fun add(request: ZeppelinRequest) {
        if (request.paragraphId != null) requests.filter { it.paragraphId == request.paragraphId }.forEach(::release)
        // Zeppelin can skip a reply. An old request must not take the replies of the next ones.
        requests.removeIf { it.isExpired() }
        requests.add(request)
    }

    @Synchronized
    fun remove(request: ZeppelinRequest) {
        requests.remove(request)
    }

    @Synchronized
    fun takeOldest(replyOp: String, paragraphId: String? = null): ZeppelinRequest? =
        requests.firstOrNull { it.replyOp == replyOp && it.paragraphId == paragraphId }?.also { requests.remove(it) }

    /** Zeppelin sends the same event during a run and after a change by another client. Only the params show whose event it is. */
    fun confirmNoteParams(saved: JsonNode) {
        val confirmed = synchronized(this) {
            requests.filter { it.noteParams?.equals(SAME_VALUE, saved) == true }.also { requests.removeAll(it) }
        }
        confirmed.forEach { it.answer.complete(saved) }
    }

    @Synchronized
    fun releaseAll() {
        requests.forEach(::release)
        requests.clear()
    }

    private fun release(request: ZeppelinRequest) {
        if (request.paragraphId != null) request.answer.complete(mapper.createArrayNode())
        else request.answer.completeExceptionally(RuntimeException(CLOSED_CONNECTION))
    }
}
