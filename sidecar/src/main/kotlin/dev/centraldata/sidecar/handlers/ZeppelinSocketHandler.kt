package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.Notifier
import dev.centraldata.sidecar.requireText
import java.net.URI
import java.net.http.WebSocket
import java.net.http.WebSocketHandshakeException
import java.time.Duration
import java.util.UUID
import java.util.concurrent.CompletionException
import java.util.concurrent.atomic.AtomicReference

private val REFUSAL_OPS = setOf("AUTH_INFO", "ERROR_INFO")

/** A request that needs the WebSocket of Zeppelin. */
abstract class ZeppelinSocketHandler(mapper: ObjectMapper) : ZeppelinNotePathHandler(mapper) {
    /** Opens the note. Zeppelin 0.7 ignores a change from a connection without an open note. */
    protected fun openSession(params: JsonNode, notifier: Notifier): ZeppelinLiveSession {
        val noteId = params.requireText("noteId")
        val origin = origin(params)
        val session = ZeppelinLiveSession(
            UUID.randomUUID().toString(), ticket(params), mapper, modelMapper, notifier, origin, noteId)
        session.attach(connect(params, session, origin))
        try {
            session.send("GET_NOTE", mapper.createObjectNode().put("id", noteId))
        } catch (e: Exception) {
            // The CLOSED event of an ended session tells the reason. The caller needs the session id to match it.
            if (!session.isEnded) {
                session.close()
                throw e
            }
        }
        return session
    }

    /** Sends one change through a connection of its own. Old versions have no REST request for some changes. */
    protected fun sendChange(params: JsonNode, op: String, data: ObjectNode) {
        val refusal = AtomicReference<String>()
        val session = openSession(params) { _, event ->
            if (event.path("op").asText() in REFUSAL_OPS) refusal.set(event.path("data").text("info"))
        }
        try {
            session.send(op, data)
            session.awaitHandled()
        } finally {
            session.close()
        }
        refusal.get()?.let { throw RuntimeException(it) }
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
