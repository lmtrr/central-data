package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.NullNode
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.Notifier
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import java.net.URI
import java.net.http.WebSocket
import java.net.http.WebSocketHandshakeException
import java.time.Duration
import java.util.UUID
import java.util.concurrent.CompletionException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private const val PING_SECONDS = 10L
private const val DEFAULT_COMPLETION_TIMEOUT_MS = 4000L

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
