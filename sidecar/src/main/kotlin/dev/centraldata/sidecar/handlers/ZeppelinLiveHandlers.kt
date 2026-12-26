package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.NullNode
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.Notifier
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.model.PARAGRAPH_DATES
import dev.centraldata.sidecar.model.ZeppelinNote
import dev.centraldata.sidecar.model.ZeppelinParagraph
import dev.centraldata.sidecar.model.serverOffset
import dev.centraldata.sidecar.model.ZeppelinTicket
import dev.centraldata.sidecar.requireText
import java.net.URI
import java.net.http.WebSocket
import java.net.http.WebSocketHandshakeException
import java.nio.ByteBuffer
import java.time.Duration
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.CompletionStage
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.slf4j.LoggerFactory

private const val EVENT_METHOD = "zeppelin.live.event"
private const val CLOSED_OP = "CLOSED"
private const val PING_SECONDS = 10L
private const val SEND_TIMEOUT_SECONDS = 10L
// Zeppelin handles one message at a time, so a slow completion delays the answers to the pings.
internal const val MAX_UNANSWERED_PINGS = 5
private const val DEFAULT_COMPLETION_TIMEOUT_MS = 4000L
private const val REPLY_TIMEOUT_SECONDS = 10L
private const val CLOSED_CONNECTION = "The live connection to Zeppelin is closed"
private const val COMPLETION_REPLY = "COMPLETION_LIST"
private const val SETTINGS_REPLY = "INTERPRETER_SETTINGS"
private const val BINDINGS_REPLY = "INTERPRETER_BINDINGS"
private const val NOTE_FORMS_OP = "SAVE_NOTE_FORMS"
private const val NOTE_LIST_OP = "NOTES_INFO"
private const val NOTE_MISSING_OP = "NOTE_MISSING"
private val MAX_REQUEST_AGE_NANOS = TimeUnit.SECONDS.toNanos(30)

private val FORWARDED_OPS = setOf(
    "NOTE", "PARAGRAPH", "PARAGRAPH_ADDED", "PARAGRAPH_REMOVED", "PARAGRAPH_MOVED",
    "PARAGRAPH_APPEND_OUTPUT", "PARAGRAPH_UPDATE_OUTPUT", "PROGRESS", "NOTE_RUNNING_STATUS",
    "ERROR_INFO", "AUTH_INFO", "SESSION_LOGOUT", NOTE_FORMS_OP,
)

// Zeppelin reads each number as a double, so it returns 2 as 2.0.
private val SAME_VALUE = Comparator<JsonNode> { a, b ->
    when {
        a.isNumber && b.isNumber -> a.doubleValue().compareTo(b.doubleValue())
        a == b -> 0
        else -> 1
    }
}

private val log = LoggerFactory.getLogger("ZeppelinLive")

/** Only a completion has a paragraph id. Only a change of the note forms has params. */
private class PendingRequest(val replyOp: String, val paragraphId: String? = null, val noteParams: ObjectNode? = null) {
    val answer = CompletableFuture<JsonNode>()
    private val createdAt = System.nanoTime()

    fun isExpired() = System.nanoTime() - createdAt > MAX_REQUEST_AGE_NANOS
}

class ZeppelinLiveSession(
    val id: String,
    private val ticket: ZeppelinTicket,
    private val mapper: ObjectMapper,
    private val modelMapper: ObjectMapper,
    private val notifier: Notifier,
    private val origin: String,
    private val noteId: String,
) : WebSocket.Listener {
    private val frames = StringBuilder()
    /** The requests without a reply, oldest first. Use it only in synchronized(pending). */
    private val pending = mutableListOf<PendingRequest>()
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
            request("COMPLETION", data, PendingRequest(COMPLETION_REPLY, paragraphId)).get(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (e: TimeoutException) {
            mapper.createArrayNode()
        }
    }

    /** The settings also contain properties with passwords. Only the names leave this method. */
    fun interpreters(): JsonNode {
        val reply = ask("GET_INTERPRETER_SETTINGS", mapper.createObjectNode(), PendingRequest(SETTINGS_REPLY))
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

    fun saveDefaultInterpreter(group: String) {
        val data = mapper.createObjectNode().put("noteId", noteId)
        data.putArray("selectedSettingIds").add(group)
        ask("SAVE_INTERPRETER_BINDINGS", data, PendingRequest(BINDINGS_REPLY))
    }

    fun saveNoteParams(params: ObjectNode) {
        val data = mapper.createObjectNode().put("noteId", noteId)
        data.set<ObjectNode>("noteParams", params)
        ask(NOTE_FORMS_OP, data, PendingRequest(NOTE_FORMS_OP, noteParams = params))
    }

    private fun ask(op: String, data: ObjectNode, request: PendingRequest): JsonNode = try {
        request(op, data, request).get(REPLY_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    } catch (e: TimeoutException) {
        throw RuntimeException("Zeppelin did not answer $op in $REPLY_TIMEOUT_SECONDS s")
    } catch (e: ExecutionException) {
        throw e.cause ?: e
    }

    // A reply has no request id, and Zeppelin replies in the order of the requests.
    // Thus one lock keeps the queue and the sends in the same order.
    private fun request(op: String, data: ObjectNode, request: PendingRequest): CompletableFuture<JsonNode> = synchronized(this) {
        enqueue(request)
        try {
            send(op, data)
        } catch (e: Exception) {
            synchronized(pending) { pending.remove(request) }
            throw e
        }
        request.answer
    }

    private fun enqueue(request: PendingRequest) = synchronized(pending) {
        if (request.paragraphId != null) pending.filter { it.paragraphId == request.paragraphId }.forEach(::release)
        // Zeppelin can skip a reply. An old request must not take the replies of the next ones.
        pending.removeIf { it.isExpired() }
        pending.add(request)
    }

    private fun release(request: PendingRequest) {
        if (request.paragraphId != null) request.answer.complete(mapper.createArrayNode())
        else request.answer.completeExceptionally(RuntimeException(CLOSED_CONNECTION))
    }

    fun ping() {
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
        synchronized(pending) {
            pending.forEach(::release)
            pending.clear()
        }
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
            takeOldest(op, paragraphId)?.answer?.complete(candidates)
            return
        }
        if (op == SETTINGS_REPLY || op == BINDINGS_REPLY) {
            takeOldest(op)?.answer?.complete(data)
            return
        }
        if (op == NOTE_LIST_OP) return checkNoteList(data.path("notes"))
        if (op in FORWARDED_OPS) emit(op, normalize(op, data))
        if (op == NOTE_FORMS_OP) confirmNoteParams(data.at("/formsData/params"))
    }

    /** Zeppelin has no event for the delete of a note. It sends the new list, and an empty list while it starts. */
    private fun checkNoteList(notes: JsonNode) {
        if (notes.isEmpty || notes.any { it.path("id").asText() == noteId }) return
        emit(NOTE_MISSING_OP, mapper.createObjectNode())
    }

    /** Zeppelin sends the same event during a run and after a change by another client. Only the params show whose event it is. */
    private fun confirmNoteParams(saved: JsonNode) {
        val confirmed = synchronized(pending) {
            pending.filter { it.noteParams?.equals(SAME_VALUE, saved) == true }.also { pending.removeAll(it) }
        }
        confirmed.forEach { it.answer.complete(saved) }
    }

    private fun takeOldest(replyOp: String, paragraphId: String? = null): PendingRequest? = synchronized(pending) {
        pending.firstOrNull { it.replyOp == replyOp && it.paragraphId == paragraphId }?.also { pending.remove(it) }
    }

    // The note and the paragraph get the same shape as the answers of zeppelin.note.get and zeppelin.paragraph.get.
    private fun normalize(op: String, data: JsonNode): JsonNode {
        if (data !is ObjectNode) return data
        val result = data.deepCopy()
        when (op) {
            "NOTE" -> result.get("note")?.takeIf { it.isObject }?.let {
                addOffsets(result, it.path("paragraphs"))
                result.set<ObjectNode>("note", mapper.valueToTree(modelMapper.treeToValue(it, ZeppelinNote::class.java)))
            }
            "PARAGRAPH", "PARAGRAPH_ADDED" -> result.get("paragraph")?.takeIf { it.isObject }?.let {
                addOffsets(result, listOf(it))
                result.set<ObjectNode>("paragraph", mapper.valueToTree(modelMapper.treeToValue(it, ZeppelinParagraph::class.java)))
            }
        }
        return result
    }

    private fun addOffsets(data: ObjectNode, paragraphs: Iterable<JsonNode>) {
        val offsets = paragraphs.flatMap { cell -> PARAGRAPH_DATES.mapNotNull { serverOffset(cell.path(it).asText("")) } }.toMap()
        if (offsets.isNotEmpty()) data.set<ObjectNode>("offsets", mapper.valueToTree(offsets))
    }

    private fun emit(op: String, data: JsonNode) {
        val params = mapper.createObjectNode().put("sessionId", id).put("op", op)
        params.set<ObjectNode>("data", data)
        notifier.notify(EVENT_METHOD, params)
    }
}

internal object ZeppelinLiveSessions {
    private val sessions = ConcurrentHashMap<String, ZeppelinLiveSession>()
    private val pinger = Executors.newSingleThreadScheduledExecutor { task ->
        Thread(task, "zeppelin-live-ping").apply { isDaemon = true }
    }

    init {
        // Zeppelin closes a WebSocket that is idle. Its web client sends the same message.
        // A fixed rate would send the missed pings together after a delay, and the server could not answer in time.
        pinger.scheduleWithFixedDelay({ sessions.values.forEach { it.ping() } }, PING_SECONDS, PING_SECONDS, TimeUnit.SECONDS)
    }

    fun add(session: ZeppelinLiveSession) {
        sessions[session.id] = session
    }

    fun remove(id: String) {
        sessions.remove(id)
    }

    fun get(params: JsonNode?): ZeppelinLiveSession {
        val id = params.requireText("sessionId")
        return sessions[id] ?: throw InvalidParamsException("Unknown live session: $id")
    }
}

class ZeppelinLiveOpenHandler(mapper: ObjectMapper, private val notifier: Notifier) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val noteId = params.requireText("noteId")
        val origin = origin(params)
        val session = ZeppelinLiveSession(
            UUID.randomUUID().toString(), ticket(params), mapper, modelMapper, notifier, origin, noteId)
        session.attach(connect(params, session, origin))
        try {
            session.send("GET_NOTE", mapper.createObjectNode().put("id", noteId))
            ZeppelinLiveSessions.add(session)
        } catch (e: Exception) {
            // The CLOSED event of an ended session tells the reason. The caller needs the session id to match it.
            if (!session.isEnded) {
                session.close()
                throw e
            }
        }
        if (session.isEnded) ZeppelinLiveSessions.remove(session.id)
        return mapper.createObjectNode().put("sessionId", session.id)
    }

    private fun baseUrl(params: JsonNode): String {
        val base = params.requireText("url").trimEnd('/')
        if (!base.startsWith("http")) throw InvalidParamsException("The Zeppelin URL must start with http or https")
        return base
    }

    private fun origin(params: JsonNode): String {
        val baseUri = URI.create(baseUrl(params))
        return "${baseUri.scheme}://${tunneledAuthority(params, baseUri) ?: baseUri.rawAuthority}"
    }

    private fun connect(params: JsonNode, session: ZeppelinLiveSession, origin: String): WebSocket {
        val base = baseUrl(params)
        val baseUri = URI.create(base)
        val realAuthority = tunneledAuthority(params, baseUri)
        val builder = httpClientFor(params, baseUri, sessionKey(params)).newWebSocketBuilder()
            // Without this limit, a connection could open after this method failed, and no one would close it.
            .connectTimeout(Duration.ofSeconds(minOf(CONNECT_TIMEOUT_SECONDS, timeoutSec(params))))
            .header("Origin", origin)
        realAuthority?.let { builder.header("Host", it) }
        basicCredentials(params)?.let { builder.header("Authorization", it.header()) }
        val uri = URI.create("ws" + base.removePrefix("http") + "/ws")
        return try {
            builder.buildAsync(uri, session).join()
        } catch (e: CompletionException) {
            throw RuntimeException("Cannot open the Zeppelin WebSocket at ${realUrl(params, uri)}: ${failureText(e.cause ?: e)}", e)
        }
    }

    private fun failureText(e: Throwable): String {
        if (e is WebSocketHandshakeException) return "HTTP ${e.response.statusCode()}"
        return e.message ?: e.javaClass.simpleName
    }
}

class ZeppelinLiveCloseHandler : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        ZeppelinLiveSessions.get(params).close()
        return NullNode.instance
    }
}

class ZeppelinLiveCompleteHandler : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        val session = ZeppelinLiveSessions.get(params)
        val cursor = params?.get("cursor")?.takeIf { it.isIntegralNumber }?.asInt()
            ?: throw InvalidParamsException("Missing or invalid param: cursor")
        val timeoutMs = params.get("timeoutMs")?.takeIf { it.isNumber }?.asLong() ?: DEFAULT_COMPLETION_TIMEOUT_MS
        return session.complete(params.requireText("paragraphId"), params.requireText("buf"), cursor, timeoutMs)
    }
}

class ZeppelinLiveInterpretersHandler : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode = ZeppelinLiveSessions.get(params).interpreters()
}

class ZeppelinLiveDefaultInterpreterHandler : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        ZeppelinLiveSessions.get(params).saveDefaultInterpreter(params.requireText("group"))
        return NullNode.instance
    }
}

class ZeppelinLiveNoteParamsHandler : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        val noteParams = params?.get("params") as? ObjectNode ?: throw InvalidParamsException("Missing or invalid param: params")
        ZeppelinLiveSessions.get(params).saveNoteParams(noteParams)
        return NullNode.instance
    }
}
