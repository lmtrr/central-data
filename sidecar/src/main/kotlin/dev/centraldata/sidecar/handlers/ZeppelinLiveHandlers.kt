package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.NullNode
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.Notifier
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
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

    private val sleepWatch = SleepWatch()

    init {
        // Zeppelin closes a WebSocket that is idle. Its web client sends the same message.
        // A fixed rate would send the missed pings together after a delay, and the server could not answer in time.
        pinger.scheduleWithFixedDelay(::pingAll, PING_SECONDS, PING_SECONDS, TimeUnit.SECONDS)
    }

    private fun pingAll() {
        val hasSlept = sleepWatch.hasSlept()
        sleepWatch.restart()
        sessions.values.forEach { it.ping(hasSlept) }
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

class ZeppelinLiveOpenHandler(mapper: ObjectMapper, private val notifier: Notifier) : ZeppelinSocketHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val session = openSession(params, notifier)
        if (!session.isEnded) ZeppelinLiveSessions.add(session)
        // The session can end between these two lines.
        if (session.isEnded) ZeppelinLiveSessions.remove(session.id)
        return mapper.createObjectNode().put("sessionId", session.id)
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
