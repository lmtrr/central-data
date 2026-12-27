package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.ZeppelinLiveSession
import dev.centraldata.sidecar.handlers.MAX_UNANSWERED_PINGS
import dev.centraldata.sidecar.handlers.ZeppelinLiveSessions
import dev.centraldata.sidecar.handlers.registerHandlers
import java.nio.ByteBuffer
import java.util.concurrent.CompletableFuture
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.eclipse.jetty.server.Handler
import org.eclipse.jetty.server.Request
import org.eclipse.jetty.server.Response
import org.eclipse.jetty.server.Server
import org.eclipse.jetty.server.ServerConnector
import org.eclipse.jetty.server.handler.ContextHandler
import org.eclipse.jetty.util.Callback
import org.eclipse.jetty.websocket.api.Callback as WebSocketCallback
import org.eclipse.jetty.websocket.api.Session
import org.eclipse.jetty.websocket.server.WebSocketUpgradeHandler
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

private const val WAIT_SECONDS = 5L
private const val QUIET_MS = 300L
private const val REFUSAL_ATTEMPTS = 30
private const val PINGS = MAX_UNANSWERED_PINGS + 1
private const val TICKET = """{"status":"OK","body":{"principal":"dev","ticket":"t-123","roles":"[\"admin\"]"}}"""
private const val ANONYMOUS_TICKET = """{"status":"OK","body":{"principal":"anonymous","ticket":"anonymous","roles":""}}"""

class ZeppelinLiveTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val notifications = LinkedBlockingQueue<JsonNode>()
    private val dispatcher = Dispatcher(mapper).also {
        registerHandlers(it, mapper) { method, params ->
            notifications.add(mapper.createObjectNode().put("method", method).set("params", params))
        }
    }
    private val received = LinkedBlockingQueue<JsonNode>()
    private val server = Server()
    private val connector = ServerConnector(server).apply { host = "127.0.0.1" }
    // The client can finish its handshake before the server opens its session.
    private val openedSession = CompletableFuture<Session>()
    @Volatile private var loginRequired = false
    @Volatile private var loginStatus = 200
    @Volatile private var refusesOrigin = false
    @Volatile private var refusesUpgrade = false
    @Volatile private var answersPings = true
    @Volatile private var answersSettings = true
    // Zeppelin 0.7 has no REST request for the text of a cell, and 0.7 and 0.8 have none for the name of a note.
    @Volatile private var oldNote = """{"id":"2N9M2K968","name":"/old","config":{"looknfeel":"default"}}"""
    @Volatile private var oldCell = """{"id":"p1","title":"t","text":"old","config":{"colWidth":6},"settings":{"params":{"day":"1"},"forms":{}}}"""
    @Volatile private var refusesWrites = false
    private val handledPongs = LinkedBlockingQueue<ByteBuffer>()
    @Volatile private var upgradeHeaders = emptyList<String>()

    inner class ZeppelinSocket : Session.Listener.AbstractAutoDemanding() {
        override fun onWebSocketOpen(session: Session) {
            super.onWebSocketOpen(session)
            openedSession.complete(session)
            if (refusesOrigin) session.close()
        }

        override fun onWebSocketText(message: String) {
            val node = mapper.readTree(message)
            received.add(node)
            if (node["op"].asText() in listOf("COMMIT_PARAGRAPH", "NOTE_UPDATE")) return write(node["op"].asText(), node["data"])
            if (node["op"].asText() == "GET_INTERPRETER_SETTINGS") {
                if (!answersSettings) return
                return push("""{"op":"INTERPRETER_SETTINGS","data":{"interpreterSettings":[{"id":"2ABC","name":"spark","group":"spark",
                    "interpreterGroup":[{"name":"spark","class":"x"},{"name":"sql","class":"y"}],
                    "properties":{"password":{"name":"password","value":"secret","type":"password"}}}]}}""")
            }
            if (node["op"].asText() == "SAVE_INTERPRETER_BINDINGS") {
                return push("""{"op":"INTERPRETER_BINDINGS","data":{"interpreterBindings":[]}}""")
            }
            if (node.get("op").asText() != "COMPLETION") return
            if (node["data"]["id"].asText() == "pending") return
            push("""{"op":"COMPLETION_LIST","data":{"id":"${node.get("data").get("id").asText()}",
                "completions":[{"name":"createDataFrame","value":"createDataFrame","meta":"method"}]}}""")
        }

        private fun write(op: String, data: JsonNode) {
            if (refusesWrites) return push("""{"op":"AUTH_INFO","data":{"info":"Insufficient privileges to write note."}}""")
            if (op == "NOTE_UPDATE") {
                oldNote = data.toString()
                return
            }
            val cell = mapper.createObjectNode().put("id", data["id"].asText())
                .put("title", data["title"].asText()).put("text", data["paragraph"].asText())
            cell.set<JsonNode>("config", data["config"])
            cell.putObject("settings").set<JsonNode>("params", data["params"])
            oldCell = cell.toString()
        }

        override fun onWebSocketPing(payload: ByteBuffer) {
            if (!answersPings) return
            // The client answers the second ping only after it handled the pong.
            val pingBack = { session.sendPing(ByteBuffer.allocate(0), WebSocketCallback.NOOP) }
            session.sendPong(payload, WebSocketCallback.from(pingBack) { })
        }

        override fun onWebSocketPong(payload: ByteBuffer) {
            handledPongs.add(payload)
        }
    }

    @BeforeEach
    fun start() {
        server.addConnector(connector)
        val context = ContextHandler("/")
        val upgrade = WebSocketUpgradeHandler.from(server, context) { container ->
            container.addMapping("/ws") { request, response, callback ->
                if (refusesUpgrade) {
                    Response.writeError(request, response, callback, 403)
                    return@addMapping null
                }
                upgradeHeaders = listOf(request.headers["Host"], request.headers["Origin"])
                ZeppelinSocket()
            }
        }
        upgrade.handler = object : Handler.Abstract() {
            override fun handle(request: Request, response: Response, callback: Callback): Boolean {
                val body = when (request.httpURI.path) {
                    "/api/security/ticket" -> if (loginRequired) ANONYMOUS_TICKET else TICKET
                    "/api/login" -> """{"status":"OK"}""".also {
                        response.status = loginStatus
                        if (loginStatus == 200) loginRequired = false
                    }
                    "/api/notebook/2N9M2K968" -> """{"status":"OK","body":$oldNote}"""
                    "/api/notebook/2N9M2K968/rename" -> "".also { response.status = 404 }
                    "/api/notebook/2N9M2K968/paragraph/p1" ->
                        if (request.method == "GET") """{"status":"OK","body":$oldCell}""" else "".also { response.status = 405 }
                    else -> return false
                }
                response.write(true, ByteBuffer.wrap(body.toByteArray()), callback)
                return true
            }
        }
        context.handler = upgrade
        server.handler = context
        server.start()
    }

    @AfterEach
    fun stop() = server.stop()

    private fun call(method: String, params: Map<String, Any>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(
            mapper.writeValueAsString(mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params)))))

    private fun open(extra: Map<String, Any> = emptyMap()): String {
        val response = call("zeppelin.live.open", mapOf(
            "url" to "http://127.0.0.1:${connector.localPort}", "noteId" to "2N9M2K968") + extra)
        return response.get("result")?.get("sessionId")?.asText() ?: error("open failed: $response")
    }

    private fun serverSession(): Session = openedSession.get(WAIT_SECONDS, TimeUnit.SECONDS)

    private fun push(message: String) = serverSession().sendText(message, WebSocketCallback.NOOP)

    private fun session(sessionId: String): ZeppelinLiveSession =
        ZeppelinLiveSessions.get(mapper.createObjectNode().put("sessionId", sessionId))

    private fun nextRequest(op: String): JsonNode =
        generateSequence { received.poll(WAIT_SECONDS, TimeUnit.SECONDS) }.first { it["op"].asText() == op }

    /** The server gets the request, and it does not answer until [answerPending]. */
    private fun askPending(sessionId: String, timeoutMs: Long): CompletableFuture<JsonNode> {
        val answer = CompletableFuture.supplyAsync {
            call("zeppelin.live.complete", mapOf("sessionId" to sessionId, "paragraphId" to "pending",
                "buf" to "spark.", "cursor" to 6, "timeoutMs" to timeoutMs))["result"]
        }
        nextRequest("COMPLETION")
        return answer
    }

    private fun answerPending(name: String) =
        push("""{"op":"COMPLETION_LIST","data":{"id":"pending","completions":[{"name":"$name"}]}}""")

    private fun noteForms(params: String) =
        """{"op":"SAVE_NOTE_FORMS","data":{"formsData":{"params":$params,"forms":{"city":{"name":"city"}}}}}"""

    private fun nextEvent(op: String): JsonNode {
        while (true) {
            val notification = notifications.poll(WAIT_SECONDS, TimeUnit.SECONDS) ?: error("no $op event")
            assertEquals("zeppelin.live.event", notification.get("method").asText())
            if (notification.get("params").get("op").asText() == op) return notification.get("params")
        }
    }

    @Test
    fun `a server behind a tunnel gets its own name in the Host and Origin headers`() {
        open(mapOf("tunnelHosts" to mapOf("${connector.localPort}" to "zeppelin.test:8080")))
        assertEquals(listOf("zeppelin.test:8080", "http://zeppelin.test:8080"), upgradeHeaders)
    }

    @Test
    fun `a failure behind a tunnel tells the address of the server and not the local port`() {
        refusesUpgrade = true
        val response = call("zeppelin.live.open", mapOf("url" to "http://127.0.0.1:${connector.localPort}", "noteId" to "n",
            "tunnelHosts" to mapOf("${connector.localPort}" to "zeppelin.test:8080")))
        assertEquals("Cannot open the Zeppelin WebSocket at ws://zeppelin.test:8080/ws: HTTP 403", response.at("/error/message").asText())
    }

    private fun updateOldCell(): JsonNode = call("zeppelin.paragraph.update", mapOf(
        "url" to "http://127.0.0.1:${connector.localPort}", "noteId" to "2N9M2K968", "paragraphId" to "p1",
        "title" to "t", "text" to "new", "expected" to mapOf("title" to "t", "text" to "old")))

    private fun renameOldNote(): JsonNode = call("zeppelin.note.rename", mapOf(
        "url" to "http://127.0.0.1:${connector.localPort}", "noteId" to "2N9M2K968", "path" to "/a/new"))

    @Test
    fun `an edit goes through the WebSocket when the server has no REST request for it`() {
        assertEquals("""{"saved":true}""", updateOldCell()["result"].toString())
        assertEquals("""{"id":"p1","title":"t","text":"new","config":{"colWidth":6},"settings":{"params":{"day":"1"}}}""", oldCell)
        assertEquals(0, notifications.size)
    }

    @Test
    fun `a rename goes through the WebSocket when the server has no REST request for it`() {
        assertNull(renameOldNote()["error"])
        assertEquals("""{"id":"2N9M2K968","name":"/a/new","config":{"looknfeel":"default"}}""", oldNote)
    }

    @Test
    fun `a change that the server refuses on the WebSocket gives its reason`() {
        refusesWrites = true
        assertEquals("Insufficient privileges to write note.", updateOldCell().at("/error/message").asText())
    }

    @Test
    fun `open subscribes to the note with the ticket of the session`() {
        open()
        val message = received.poll(WAIT_SECONDS, TimeUnit.SECONDS)
        assertNotNull(message)
        assertEquals("GET_NOTE", message!!.get("op").asText())
        assertEquals("2N9M2K968", message.get("data").get("id").asText())
        assertEquals("dev", message.get("principal").asText())
        assertEquals("t-123", message.get("ticket").asText())
    }

    @Test
    fun `open logs in when the server gives the anonymous ticket to a connection with a user`() {
        loginRequired = true
        open(mapOf("zeppelinUser" to "dev", "zeppelinPassword" to "secret"))
        val message = received.poll(WAIT_SECONDS, TimeUnit.SECONDS)
        assertEquals("dev", message?.get("principal")?.asText())
    }

    @Test
    fun `open uses the anonymous ticket when the server without a login answers a login with 500`() {
        loginRequired = true
        loginStatus = 500
        open(mapOf("zeppelinUser" to "dev", "zeppelinPassword" to "secret"))
        assertEquals("anonymous", nextRequest("GET_NOTE")["principal"].asText())
    }

    @Test
    fun `open fails when the server refuses the login`() {
        loginRequired = true
        loginStatus = 403
        val response = call("zeppelin.live.open", mapOf("url" to "http://127.0.0.1:${connector.localPort}",
            "noteId" to "2N9M2K968", "zeppelinUser" to "dev", "zeppelinPassword" to "secret"))
        assertEquals(true, response.at("/error/message").asText().startsWith("Zeppelin refused the login of dev."), "$response")
    }

    @Test
    fun `a message of the server becomes a notification with the session id`() {
        val sessionId = open()
        push("""{"op":"PARAGRAPH_APPEND_OUTPUT","data":{"noteId":"2N9M2K968","paragraphId":"p1","index":0,"data":"row 1\n"}}""")
        val event = nextEvent("PARAGRAPH_APPEND_OUTPUT")
        assertEquals(sessionId, event.get("sessionId").asText())
        assertEquals("row 1\n", event.get("data").get("data").asText())
    }

    @Test
    fun `a paragraph message has the shape of zeppelin paragraph get`() {
        open()
        push("""{"op":"PARAGRAPH","data":{"paragraph":{"id":"p1","text":"%sql select 1","status":"RUNNING",
            "jobName":"not in the model","results":{"code":"SUCCESS","msg":[{"type":"TEXT","data":"1"}]}}}}""")
        val paragraph = nextEvent("PARAGRAPH").get("data").get("paragraph")
        assertEquals("RUNNING", paragraph.get("status").asText())
        assertEquals("1", paragraph.get("results").get("msg").get(0).get("data").asText())
        assertEquals(false, paragraph.has("jobName"))
    }

    @Test
    fun `an event gives the offsets of the dates that have a zone`() {
        open()
        push("""{"op":"PARAGRAPH","data":{"paragraph":{"id":"p1","dateStarted":"2026-12-04T23:06:27+0900","dateFinished":"2026-07-04T23:06:27-0330"}}}""")
        val offsets = nextEvent("PARAGRAPH")["data"]["offsets"]
        assertEquals("""{"2026-12-04T23:06:27":540,"2026-07-04T23:06:27":-210}""", offsets.toString())
        push("""{"op":"PARAGRAPH","data":{"paragraph":{"id":"p1","dateStarted":"Dec 4, 2026, 11:06:27 PM"}}}""")
        assertFalse(nextEvent("PARAGRAPH")["data"].has("offsets"))
    }

    @Test
    fun `closing a tab releases an unanswered completion immediately`() {
        val sessionId = open()
        val result = askPending(sessionId, timeoutMs = 10_000)
        call("zeppelin.live.close", mapOf("sessionId" to sessionId))
        assertEquals("[]", result.get(1, TimeUnit.SECONDS).toString())
    }

    @Test
    fun `the answer to a replaced completion does not go to the new one`() {
        val sessionId = open()
        val replaced = askPending(sessionId, timeoutMs = 10_000)
        val current = askPending(sessionId, timeoutMs = 10_000)
        assertEquals("[]", replaced.get(1, TimeUnit.SECONDS).toString())
        answerPending("old")
        answerPending("new")
        assertEquals("""[{"name":"new"}]""", current.get(WAIT_SECONDS, TimeUnit.SECONDS).toString())
    }

    @Test
    fun `the late answer to a completion that timed out does not go to the next one`() {
        val sessionId = open()
        assertEquals("[]", askPending(sessionId, timeoutMs = 1).get(WAIT_SECONDS, TimeUnit.SECONDS).toString())
        val current = askPending(sessionId, timeoutMs = 10_000)
        answerPending("old")
        answerPending("new")
        assertEquals("""[{"name":"new"}]""", current.get(WAIT_SECONDS, TimeUnit.SECONDS).toString())
    }

    @Test
    fun `a connection without answers to the pings ends with a CLOSED event`() {
        answersPings = false
        val sessionId = open()
        val session = session(sessionId)
        repeat(MAX_UNANSWERED_PINGS) { session.ping() }
        assertEquals(false, session.isEnded)
        session.ping()
        val closed = nextEvent("CLOSED")
        assertEquals(sessionId, closed["sessionId"].asText())
        assertEquals("the server does not answer", closed["data"]["reason"].asText())
    }

    @Test
    fun `after a sleep of the computer one ping without an answer ends the connection`() {
        answersPings = false
        val session = session(open())
        session.ping(hasSlept = true)
        assertEquals(false, session.isEnded)
        session.ping()
        assertEquals("the server does not answer", nextEvent("CLOSED")["data"]["reason"].asText())
    }

    @Test
    fun `a quiet connection that answers the pings stays open`() {
        val session = session(open())
        repeat(PINGS) {
            session.ping()
            assertNotNull(handledPongs.poll(WAIT_SECONDS, TimeUnit.SECONDS))
        }
        assertEquals(false, session.isEnded)
    }

    @Test
    fun `complete returns the candidates of the interpreter`() {
        val sessionId = open()
        val response = call("zeppelin.live.complete", mapOf(
            "sessionId" to sessionId, "paragraphId" to "p1", "buf" to "spark.cre", "cursor" to 9))
        assertEquals("createDataFrame", response.get("result").get(0).get("value").asText())
        val request = nextRequest("COMPLETION")
        assertEquals("spark.cre", request.get("data").get("buf").asText())
        assertEquals(9, request.get("data").get("cursor").asInt())
    }

    @Test
    fun `interpreters gives only the names in each group of the server`() {
        val response = call("zeppelin.live.interpreters", mapOf("sessionId" to open()))
        assertEquals(mapper.readTree("""[{"id":"2ABC","name":"spark","interpreters":["spark","sql"]}]"""), response["result"])
        assertEquals(mapper.createObjectNode(), nextRequest("GET_INTERPRETER_SETTINGS")["data"])
    }

    @Test
    fun `closing a tab fails an unanswered request for the interpreters immediately`() {
        answersSettings = false
        val sessionId = open()
        val response = CompletableFuture.supplyAsync {
            call("zeppelin.live.interpreters", mapOf("sessionId" to sessionId))
        }
        nextRequest("GET_INTERPRETER_SETTINGS")
        call("zeppelin.live.close", mapOf("sessionId" to sessionId))
        assertEquals("The live connection to Zeppelin is closed",
            response.get(1, TimeUnit.SECONDS)["error"]["message"].asText())
    }

    @Test
    fun `defaultInterpreter saves the group and waits for the server`() {
        val response = call("zeppelin.live.defaultInterpreter", mapOf("sessionId" to open(), "group" to "hive"))
        assertNull(response["error"])
        val data = nextRequest("SAVE_INTERPRETER_BINDINGS")["data"]
        assertEquals("2N9M2K968", data["noteId"].asText())
        assertEquals(mapper.readTree("""["hive"]"""), data["selectedSettingIds"])
    }

    @Test
    fun `noteParams sends all values and waits for the event with the same values`() {
        val sessionId = open()
        val params = mapOf("city" to "Hue", "day" to 2, "tags" to listOf("a"))
        val response = CompletableFuture.supplyAsync {
            call("zeppelin.live.noteParams", mapOf("sessionId" to sessionId, "params" to params))
        }
        val data = nextRequest("SAVE_NOTE_FORMS")["data"]
        assertEquals("2N9M2K968", data["noteId"].asText())
        assertEquals(mapper.valueToTree<JsonNode>(params), data["noteParams"])
        push(noteForms("""{"city":"Hanoi","day":2.0,"tags":["a"]}"""))
        nextEvent("SAVE_NOTE_FORMS")
        assertThrows(TimeoutException::class.java) { response.get(QUIET_MS, TimeUnit.MILLISECONDS) }
        push(noteForms("""{"city":"Hue","day":2.0,"tags":["a"]}"""))
        assertNull(response.get(WAIT_SECONDS, TimeUnit.SECONDS)["error"])
    }

    @Test
    fun `a change of the note forms becomes a notification`() {
        open()
        push(noteForms("""{"city":"Hue"}"""))
        assertEquals("Hue", nextEvent("SAVE_NOTE_FORMS").at("/data/formsData/params/city").asText())
    }

    @Test
    fun `a note message has the values and the forms of the note`() {
        open()
        push("""{"op":"NOTE","data":{"note":{"id":"2N9M2K968","noteParams":{"city":"Hue"},"noteForms":{"city":{"name":"city"}}}}}""")
        val note = nextEvent("NOTE")["data"]["note"]
        assertEquals("Hue", note["noteParams"]["city"].asText())
        assertEquals("city", note["noteForms"]["city"]["name"].asText())
    }

    @Test
    fun `a connection that the server closes ends with a CLOSED event`() {
        val sessionId = open()
        received.poll(WAIT_SECONDS, TimeUnit.SECONDS)
        serverSession().close()
        assertEquals(sessionId, nextEvent("CLOSED").get("sessionId").asText())
        val response = call("zeppelin.live.complete", mapOf(
            "sessionId" to sessionId, "paragraphId" to "p1", "buf" to "x", "cursor" to 1))
        assertEquals(-32602, response.get("error").get("code").asInt())
    }

    @Test
    fun `a server that closes before its first message reports the refused origin`() {
        refusesOrigin = true
        // The close can arrive before or after the answer of open. Many attempts cover both orders.
        repeat(REFUSAL_ATTEMPTS) {
            val sessionId = open()
            val closed = nextEvent("CLOSED")
            assertEquals(sessionId, closed.get("sessionId").asText())
            assertEquals("http://127.0.0.1:${connector.localPort}", closed.get("data").get("refusedOrigin")?.asText())
        }
    }

    @Test
    fun `a server that closes after a message does not report a refused origin`() {
        open()
        push("""{"op":"NOTE_RUNNING_STATUS","data":{"status":false}}""")
        nextEvent("NOTE_RUNNING_STATUS")
        serverSession().close()
        assertEquals(false, nextEvent("CLOSED").get("data").has("refusedOrigin"))
    }

    @Test
    fun `a new note list without the open note tells that the note is missing`() {
        open()
        push("""{"op":"NOTES_INFO","data":{"notes":[]}}""")
        push("""{"op":"NOTES_INFO","data":{"notes":[{"id":"2N9M2K968"},{"id":"other"}]}}""")
        push("""{"op":"NOTE_RUNNING_STATUS","data":{"status":false}}""")
        push("""{"op":"NOTES_INFO","data":{"notes":[{"id":"other"}]}}""")
        assertEquals("NOTE_RUNNING_STATUS", notifications.poll(WAIT_SECONDS, TimeUnit.SECONDS)?.get("params")?.get("op")?.asText())
        nextEvent("NOTE_MISSING")
    }

    @Test
    fun `close ends the session without a CLOSED event`() {
        val sessionId = open()
        val response = call("zeppelin.live.close", mapOf("sessionId" to sessionId))
        assertEquals(false, response.has("error"), response.toString())
        val closedEvent = generateSequence { notifications.poll(500, TimeUnit.MILLISECONDS) }
            .any { it.get("params").get("op").asText() == "CLOSED" }
        assertEquals(false, closedEvent)
        val again = call("zeppelin.live.close", mapOf("sessionId" to sessionId))
        assertEquals(-32602, again.get("error").get("code").asInt())
    }
}
