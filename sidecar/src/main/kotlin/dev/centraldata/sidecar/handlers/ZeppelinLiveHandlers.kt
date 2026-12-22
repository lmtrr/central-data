package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.NullNode
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.Notifier
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.model.ZeppelinNote
import dev.centraldata.sidecar.model.ZeppelinParagraph
import dev.centraldata.sidecar.model.ZeppelinTicket
import dev.centraldata.sidecar.requireText
import java.net.URI
import java.net.http.WebSocket
import java.time.Duration
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import org.slf4j.LoggerFactory

private const val EVENT_METHOD = "zeppelin.live.event"
private const val CLOSED_OP = "CLOSED"
private const val PING_SECONDS = 10L
private const val SEND_TIMEOUT_SECONDS = 10L
private const val DEFAULT_COMPLETION_TIMEOUT_MS = 4000L

private val FORWARDED_OPS = setOf(
    "NOTE", "PARAGRAPH", "PARAGRAPH_ADDED", "PARAGRAPH_REMOVED", "PARAGRAPH_MOVED",
    "PARAGRAPH_APPEND_OUTPUT", "PARAGRAPH_UPDATE_OUTPUT", "PROGRESS", "NOTE_RUNNING_STATUS",
    "ERROR_INFO", "AUTH_INFO", "SESSION_LOGOUT",
)

private val log = LoggerFactory.getLogger("ZeppelinLive")

class ZeppelinLiveSession(
    val id: String,
    private val ticket: ZeppelinTicket,
    private val mapper: ObjectMapper,
    private val modelMapper: ObjectMapper,
    private val notifier: Notifier,
    private val origin: String,
) : WebSocket.Listener {
    private val frames = StringBuilder()
    private val completions = ConcurrentHashMap<String, CompletableFuture<JsonNode>>()
    private val ended = AtomicBoolean(false)
    @Volatile private var socket: WebSocket? = null
    @Volatile private var hasReceived = false

    val isEnded: Boolean get() = ended.get()

    fun attach(webSocket: WebSocket) {
        socket = webSocket
    }

    fun send(op: String, data: ObjectNode = mapper.createObjectNode()) {
        val webSocket = socket?.takeIf { !isEnded } ?: throw RuntimeException("The live connection to Zeppelin is closed")
        val message = mapper.createObjectNode()
            .put("op", op)
            .put("ticket", ticket.ticket)
            .put("principal", ticket.principal)
            .put("roles", ticket.roles)
        message.set<ObjectNode>("data", data)
        // The JDK WebSocket accepts one send at a time.
        synchronized(this) {
            webSocket.sendText(mapper.writeValueAsString(message), true).get(SEND_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        }
    }

    fun complete(paragraphId: String, buffer: String, cursor: Int, timeoutMs: Long): JsonNode {
        val pending = CompletableFuture<JsonNode>()
        completions.put(paragraphId, pending)?.complete(mapper.createArrayNode())
        return try {
            send("COMPLETION", mapper.createObjectNode().put("id", paragraphId).put("buf", buffer).put("cursor", cursor))
            pending.get(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (e: TimeoutException) {
            mapper.createArrayNode()
        } finally {
            completions.remove(paragraphId, pending)
        }
    }

    fun ping() {
        try {
            send("PING")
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
        completions.values.forEach { it.complete(mapper.createArrayNode()) }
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
        if (op == "COMPLETION_LIST") {
            val paragraphId = data.get("id")?.asText() ?: return
            completions[paragraphId]?.complete(data.get("completions")?.takeIf { it.isArray } ?: mapper.createArrayNode())
            return
        }
        if (op in FORWARDED_OPS) emit(op, normalize(op, data))
    }

    // The note and the paragraph get the same shape as the answers of zeppelin.note.get and zeppelin.paragraph.get.
    private fun normalize(op: String, data: JsonNode): JsonNode {
        if (data !is ObjectNode) return data
        val result = data.deepCopy()
        when (op) {
            "NOTE" -> result.get("note")?.takeIf { it.isObject }?.let {
                result.set<ObjectNode>("note", mapper.valueToTree(modelMapper.treeToValue(it, ZeppelinNote::class.java)))
            }
            "PARAGRAPH", "PARAGRAPH_ADDED" -> result.get("paragraph")?.takeIf { it.isObject }?.let {
                result.set<ObjectNode>("paragraph", mapper.valueToTree(modelMapper.treeToValue(it, ZeppelinParagraph::class.java)))
            }
        }
        return result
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
        pinger.scheduleAtFixedRate({ sessions.values.forEach { it.ping() } }, PING_SECONDS, PING_SECONDS, TimeUnit.SECONDS)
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
            UUID.randomUUID().toString(), ticket(params), mapper, modelMapper, notifier, origin)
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
        val builder = httpClient(params, baseUri, sessionKey(params)).newWebSocketBuilder()
            .connectTimeout(Duration.ofSeconds(CONNECT_TIMEOUT_SECONDS))
            .header("Origin", origin)
        realAuthority?.let { builder.header("Host", it) }
        basicCredentials(params)?.let { builder.header("Authorization", it.header()) }
        val uri = URI.create("ws" + base.removePrefix("http") + "/ws")
        return try {
            builder.buildAsync(uri, session).get(timeoutSec(params), TimeUnit.SECONDS)
        } catch (e: ExecutionException) {
            throw RuntimeException("Cannot open the Zeppelin WebSocket at $uri: ${e.cause?.message ?: e.message}")
        } catch (e: TimeoutException) {
            throw RuntimeException("The Zeppelin WebSocket at $uri did not open in ${timeoutSec(params)} s")
        }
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
