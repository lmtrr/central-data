package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.Notifier
import dev.centraldata.sidecar.model.ZeppelinTicket
import java.net.http.WebSocket
import java.nio.ByteBuffer
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.slf4j.LoggerFactory

private const val EVENT_METHOD = "zeppelin.live.event"
private const val CLOSED_OP = "CLOSED"
private const val SEND_TIMEOUT_SECONDS = 10L
// Zeppelin handles one message at a time, so a slow completion delays the answers to the pings.
internal const val MAX_UNANSWERED_PINGS = 5
private const val REPLY_TIMEOUT_SECONDS = 10L
private const val COMPLETION_REPLY = "COMPLETION_LIST"
private const val SETTINGS_REPLY = "INTERPRETER_SETTINGS"
private const val BINDINGS_REPLY = "INTERPRETER_BINDINGS"
private const val NOTE_FORMS_OP = "SAVE_NOTE_FORMS"
private const val NOTE_LIST_OP = "NOTES_INFO"
private const val NOTE_MISSING_OP = "NOTE_MISSING"

private val FORWARDED_OPS = setOf(
    "NOTE", "PARAGRAPH", "PARAGRAPH_ADDED", "PARAGRAPH_REMOVED", "PARAGRAPH_MOVED",
    "PARAGRAPH_APPEND_OUTPUT", "PARAGRAPH_UPDATE_OUTPUT", "PROGRESS", "NOTE_RUNNING_STATUS",
    "ERROR_INFO", "AUTH_INFO", "SESSION_LOGOUT", NOTE_FORMS_OP,
)

private val log = LoggerFactory.getLogger("ZeppelinLive")

class ZeppelinLiveSession(
    val id: String,
    private val ticket: ZeppelinTicket,
    private val mapper: ObjectMapper,
    modelMapper: ObjectMapper,
    private val notifier: Notifier,
    private val origin: String,
    private val noteId: String,
) : WebSocket.Listener {
    private val frames = StringBuilder()
    private val pending = ZeppelinPendingRequests(mapper)
    private val shapes = ZeppelinEventShapes(mapper, modelMapper)
    private val unansweredPings = AtomicInteger()
    private val ended = AtomicBoolean(false)
    @Volatile private var socket: WebSocket? = null
    @Volatile private var hasReceived = false

    val isEnded: Boolean get() = ended.get()

    fun attach(webSocket: WebSocket) {
        socket = webSocket
    }

    fun send(op: String, data: ObjectNode = mapper.createObjectNode()) {
        val message = mapper.createObjectNode()
            .put("op", op)
            .put("ticket", ticket.ticket)
            .put("principal", ticket.principal)
            .put("roles", ticket.roles)
        message.set<ObjectNode>("data", data)
        sendFrame { it.sendText(mapper.writeValueAsString(message), true) }
    }

    // The JDK WebSocket accepts one send at a time.
    private fun sendFrame(start: (WebSocket) -> CompletableFuture<WebSocket>) {
        val webSocket = socket?.takeIf { !isEnded } ?: throw RuntimeException(CLOSED_CONNECTION)
        synchronized(this) { start(webSocket).get(SEND_TIMEOUT_SECONDS, TimeUnit.SECONDS) }
    }

    fun complete(paragraphId: String, buffer: String, cursor: Int, timeoutMs: Long): JsonNode {
        val data = mapper.createObjectNode().put("id", paragraphId).put("buf", buffer).put("cursor", cursor)
        return try {
            request("COMPLETION", data, ZeppelinRequest(COMPLETION_REPLY, paragraphId)).get(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (e: TimeoutException) {
            mapper.createArrayNode()
        }
    }

    /** The settings also contain properties with passwords. Only the names leave this method. */
    fun interpreters(): JsonNode {
        val reply = askSettings()
        val groups = mapper.createArrayNode()
        reply.path("interpreterSettings").forEach { setting ->
            val names = groups.addObject()
                .put("id", setting.path("id").asText())
                .put("name", setting.path("name").asText())
                .putArray("interpreters")
            setting.path("interpreterGroup").forEach { names.add(it.path("name").asText()) }
        }
        return groups
    }

    /** Zeppelin handles the messages of a connection in order, so the answer to this one comes after the earlier ones. */
    fun awaitHandled() {
        askSettings()
    }

    private fun askSettings() = ask("GET_INTERPRETER_SETTINGS", mapper.createObjectNode(), ZeppelinRequest(SETTINGS_REPLY))

    fun saveDefaultInterpreter(group: String) {
        val data = mapper.createObjectNode().put("noteId", noteId)
        data.putArray("selectedSettingIds").add(group)
        ask("SAVE_INTERPRETER_BINDINGS", data, ZeppelinRequest(BINDINGS_REPLY))
    }

    fun saveNoteParams(params: ObjectNode) {
        val data = mapper.createObjectNode().put("noteId", noteId)
        data.set<ObjectNode>("noteParams", params)
        ask(NOTE_FORMS_OP, data, ZeppelinRequest(NOTE_FORMS_OP, noteParams = params))
    }

    private fun ask(op: String, data: ObjectNode, request: ZeppelinRequest): JsonNode = try {
        request(op, data, request).get(REPLY_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    } catch (e: TimeoutException) {
        throw RuntimeException("Zeppelin did not answer $op in $REPLY_TIMEOUT_SECONDS s")
    } catch (e: ExecutionException) {
        throw e.cause ?: e
    }

    // A reply has no request id, and Zeppelin replies in the order of the requests.
    // Thus one lock keeps the queue and the sends in the same order.
    private fun request(op: String, data: ObjectNode, request: ZeppelinRequest): CompletableFuture<JsonNode> = synchronized(this) {
        pending.add(request)
        try {
            send(op, data)
        } catch (e: Exception) {
            pending.remove(request)
            throw e
        }
        request.answer
    }

    /** After a sleep, the connection is often lost, so it must answer this ping before the next one. */
    fun ping(hasSlept: Boolean = false) {
        if (hasSlept) unansweredPings.set(MAX_UNANSWERED_PINGS - 1)
        if (unansweredPings.get() >= MAX_UNANSWERED_PINGS) return end("the server does not answer")
        try {
            send("PING")
            // The pong can arrive before sendPing returns, so the count comes first.
            unansweredPings.incrementAndGet()
            sendFrame { it.sendPing(ByteBuffer.allocate(0)) }
        } catch (e: Exception) {
            end("ping failed: ${e.message}")
        }
    }

    fun close() {
        if (!finish()) return
        socket?.sendClose(WebSocket.NORMAL_CLOSURE, "")
    }

    override fun onText(webSocket: WebSocket, data: CharSequence, last: Boolean): CompletionStage<*>? {
        hasReceived = true
        unansweredPings.set(0)
        frames.append(data)
        if (last) {
            val message = frames.toString()
            frames.setLength(0)
            try {
                receive(mapper.readTree(message))
            } catch (e: Exception) {
                log.warn("Cannot read a Zeppelin message: {}", e.message)
            }
        }
        webSocket.request(1)
        return null
    }

    override fun onPong(webSocket: WebSocket, message: ByteBuffer): CompletionStage<*>? {
        unansweredPings.set(0)
        webSocket.request(1)
        return null
    }

    override fun onClose(webSocket: WebSocket, statusCode: Int, reason: String): CompletionStage<*>? {
        // Zeppelin 0.12 accepts the handshake first. Then it closes the connection when it does not allow the Origin.
        val refusedOrigin = origin.takeIf { !hasReceived && statusCode == WebSocket.NORMAL_CLOSURE }
        end("the server closed the connection ($statusCode)", refusedOrigin)
        return null
    }

    override fun onError(webSocket: WebSocket, error: Throwable) {
        end(error.message ?: error.javaClass.simpleName)
    }

    private fun finish(): Boolean {
        if (!ended.compareAndSet(false, true)) return false
        ZeppelinLiveSessions.remove(id)
        pending.releaseAll()
        return true
    }

    private fun end(reason: String, refusedOrigin: String? = null) {
        if (!finish()) return
        socket?.abort()
        val data = mapper.createObjectNode().put("reason", reason)
        refusedOrigin?.let { data.put("refusedOrigin", it) }
        emit(CLOSED_OP, data)
    }

    private fun receive(message: JsonNode) {
        val op = message.get("op")?.asText() ?: return
        val data = message.get("data") ?: mapper.createObjectNode()
        if (op == COMPLETION_REPLY) {
            val paragraphId = data.get("id")?.asText() ?: return
            val candidates = data.get("completions")?.takeIf { it.isArray } ?: mapper.createArrayNode()
            pending.takeOldest(op, paragraphId)?.answer?.complete(candidates)
            return
        }
        if (op == SETTINGS_REPLY || op == BINDINGS_REPLY) {
            pending.takeOldest(op)?.answer?.complete(data)
            return
        }
        if (op == NOTE_LIST_OP) return checkNoteList(data.path("notes"))
        if (op in FORWARDED_OPS) emit(op, shapes.normalize(op, data))
        if (op == NOTE_FORMS_OP) pending.confirmNoteParams(data.at("/formsData/params"))
    }

    /** Zeppelin has no event for the delete of a note. It sends the new list, and an empty list while it starts. */
    private fun checkNoteList(notes: JsonNode) {
        if (notes.isEmpty || notes.any { it.path("id").asText() == noteId }) return
        emit(NOTE_MISSING_OP, mapper.createObjectNode())
    }

    private fun emit(op: String, data: JsonNode) {
        val params = mapper.createObjectNode().put("sessionId", id).put("op", op)
        params.set<ObjectNode>("data", data)
        notifier.notify(EVENT_METHOD, params)
    }
}
