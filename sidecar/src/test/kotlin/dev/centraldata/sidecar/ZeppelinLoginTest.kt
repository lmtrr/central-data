package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.HttpGetHandler
import dev.centraldata.sidecar.handlers.Methods
import dev.centraldata.sidecar.handlers.registerHandlers
import java.net.InetSocketAddress
import java.net.URI
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ZeppelinLoginTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val servers = mutableListOf<HttpServer>()

    @AfterEach
    fun tearDown() = servers.forEach { it.stop(0) }

    private fun call(method: String, params: Map<String, Any>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(
            mapper.writeValueAsString(mapOf(
                "jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params)))))

    @Test
    fun `checked saves only write when the original still matches`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val writes = java.util.concurrent.ConcurrentLinkedQueue<JsonNode>()
        server.createContext("/api/notebook/n/paragraph/a") { exchange ->
            if (exchange.requestMethod == "PUT") writes.add(mapper.readTree(exchange.requestBody))
            val bytes = """{"status":"OK","body":{"id":"a","text":"one","title":null}}""".toByteArray()
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        servers.add(server)
        fun save(base: String, text: String, title: String = "") = call(Methods.ZEPPELIN_PARAGRAPH_UPDATE, mapOf(
            "url" to "http://127.0.0.1:${server.address.port}", "noteId" to "n", "paragraphId" to "a",
            "title" to "", "text" to text, "expected" to mapOf("title" to title, "text" to base)
        )).path("result")
        assertEquals("one", save("old", "two").path("conflict").path("text").asText())
        assertEquals("a", save("one", "two", "old title").path("conflict").path("id").asText())
        assertTrue(save("old", "one").path("saved").asBoolean())
        assertTrue(writes.isEmpty())
        assertTrue(save("one", "two").path("saved").asBoolean())
        assertEquals(mapper.readTree("""{"title":"","text":"two"}"""), writes.single())
    }

    @Test
    fun `a rename sends the name field and shows the reason of a refusal`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/notebook/n/rename") { exchange ->
            // Zeppelin 0.12.1 answers with HTTP 500 when the name is missing.
            val name = mapper.readTree(exchange.requestBody).path("name").asText("")
            val (status, reply) = when (name) {
                "" -> 500 to """{"status":"error","message":"Internal server error"}"""
                "/taken" -> 409 to """{"status":"CONFLICT","message":"Note '/taken' existed"}"""
                else -> 200 to """{"status":"OK","message":""}"""
            }
            exchange.sendResponseHeaders(status, reply.length.toLong())
            exchange.responseBody.use { it.write(reply.toByteArray()) }
        }
        server.start()
        servers.add(server)
        fun rename(path: String) = call(Methods.ZEPPELIN_NOTE_RENAME, mapOf(
            "url" to "http://127.0.0.1:${server.address.port}", "noteId" to "n", "path" to path))
        assertEquals(null, rename("/free").get("error"))
        assertEquals("Note '/taken' existed (HTTP 409)", rename("/taken").at("/error/message").asText())
    }

    @Test
    fun `a new note sends its path for all Zeppelin versions and asks for an empty cell`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val bodies = java.util.concurrent.ConcurrentLinkedQueue<JsonNode>()
        server.createContext("/api/notebook") { exchange ->
            bodies.add(mapper.readTree(exchange.requestBody))
            val reply = """{"status":"OK","message":"","body":"2N9"}"""
            exchange.sendResponseHeaders(200, reply.length.toLong())
            exchange.responseBody.use { it.write(reply.toByteArray()) }
        }
        server.start()
        servers.add(server)
        val created = call(Methods.ZEPPELIN_NOTE_CREATE, mapOf(
            "url" to "http://127.0.0.1:${server.address.port}", "path" to "/sales/daily"))
        assertEquals("2N9", created["result"].asText())
        val body = bodies.single()
        // Without the field that it knows, Zeppelin gives the name "Untitled Note".
        assertEquals("/sales/daily", body["name"]?.asText(), "up to 0.12.0")
        assertEquals("/sales/daily", body["notePath"]?.asText(), "from 0.12.1")
        assertEquals(true, body["addingEmptyParagraph"]?.asBoolean())
    }

    @Test
    fun `a copy of a note goes to the address of the note with the path for all Zeppelin versions`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val bodies = java.util.concurrent.ConcurrentLinkedQueue<JsonNode>()
        server.createContext("/api/notebook/2N9") { exchange ->
            bodies.add(mapper.readTree(exchange.requestBody))
            val reply = """{"status":"OK","message":"","body":"2NA"}"""
            exchange.sendResponseHeaders(200, reply.length.toLong())
            exchange.responseBody.use { it.write(reply.toByteArray()) }
        }
        server.start()
        servers.add(server)
        val copied = call(Methods.ZEPPELIN_NOTE_DUPLICATE, mapOf(
            "url" to "http://127.0.0.1:${server.address.port}", "noteId" to "2N9", "path" to "/sales/daily copy"))
        assertEquals("2NA", copied["result"].asText())
        assertEquals(mapper.readTree("""{"name":"/sales/daily copy","notePath":"/sales/daily copy"}"""), bodies.single())
    }

    @Test
    fun `proxy params map to a ProxySelector`() {
        val none = mapper.readTree("""{"proxy":{"mode":"none"}}""")
        assertEquals(null, HttpGetHandler.proxySelector(none))
        val system = mapper.readTree("""{"proxy":{"mode":"system"}}""")
        assertEquals(java.net.ProxySelector.getDefault(), HttpGetHandler.proxySelector(system))
        val http = mapper.readTree("""{"proxy":{"mode":"http","host":"proxy.local","port":3128}}""")
        val selector = HttpGetHandler.proxySelector(http)!!
        val proxies = selector.select(URI.create("http://example.com"))
        assertEquals(java.net.Proxy.Type.HTTP, proxies[0].type())
        val addr = proxies[0].address() as InetSocketAddress
        assertEquals("proxy.local", addr.hostString)
        assertEquals(3128, addr.port)
    }

    @Test
    fun `a request slower than timeoutSec fails with a clear error`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/v1/version") { exchange ->
            Thread.sleep(3000)
            val bytes = "{}".toByteArray()
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
            exchange.close()
        }
        server.start()
        servers.add(server)
        val res = call("spark.version", mapOf(
            "baseUrl" to "http://127.0.0.1:${server.address.port}", "timeoutSec" to 1))
        val message = res.get("error")?.get("message")?.asText() ?: res.toString()
        assertTrue(message.contains("timed out after 1 s"), message)
    }

    @Test
    fun `zeppelin logs in on 401 and reuses the session cookie`() {
        val logins = java.util.concurrent.atomic.AtomicInteger(0)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/login") { exchange ->
            logins.incrementAndGet()
            val body = exchange.requestBody.readBytes().toString(Charsets.UTF_8)
            val ok = body.contains("userName=dev") && body.contains("password=secret")
            exchange.responseHeaders.add("Set-Cookie", "JSESSIONID=abc; Path=/")
            exchange.sendResponseHeaders(if (ok) 200 else 403, -1)
            exchange.close()
        }
        server.createContext("/api/version") { exchange ->
            val cookie = exchange.requestHeaders.getFirst("Cookie") ?: ""
            if (cookie.contains("JSESSIONID=abc")) {
                val bytes = """{"status":"OK","body":{"version":"0.12.0"}}""".toByteArray()
                exchange.sendResponseHeaders(200, bytes.size.toLong())
                exchange.responseBody.use { it.write(bytes) }
            } else {
                exchange.sendResponseHeaders(401, -1)
            }
            exchange.close()
        }
        server.start()
        servers.add(server)
        val params = mapOf(
            "url" to "http://127.0.0.1:${server.address.port}",
            "zeppelinUser" to "dev", "zeppelinPassword" to "secret",
        )
        val res = call("zeppelin.version", params)
        assertEquals("0.12.0", res.at("/result/version").asText(), res.toString())
        assertEquals(1, logins.get())
        val res2 = call("zeppelin.version", params)
        assertEquals("0.12.0", res2.at("/result/version").asText(), res2.toString())
        assertEquals(1, logins.get())
    }

    @Test
    fun `a refused password goes to zeppelin only one time`() {
        val passwords = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val pool = java.util.concurrent.Executors.newCachedThreadPool()
        server.executor = pool
        server.createContext("/api/") { exchange ->
            if (exchange.requestURI.path == "/api/login") {
                passwords.add(exchange.requestBody.readBytes().decodeToString().substringAfter("password="))
                Thread.sleep(200)
                exchange.sendResponseHeaders(403, -1)
            } else {
                exchange.sendResponseHeaders(401, -1)
            }
            exchange.close()
        }
        server.start()
        servers.add(server)
        fun read(method: String, password: String) = call(method, mapOf("url" to "http://127.0.0.1:${server.address.port}",
            "noteId" to "n", "zeppelinUser" to "dev", "zeppelinPassword" to password)).at("/error/message").asText()
        try {
            // An open notebook sends some requests at the same time, and then it polls.
            val messages = pool.invokeAll(List(3) { java.util.concurrent.Callable { read("zeppelin.notes", "old") } }).map { it.get() }
            assertEquals(listOf("old"), passwords.toList())
            assertTrue(messages.all { it.startsWith("Zeppelin refused the login of dev.") }, messages.toString())
            assertTrue(read("zeppelin.note.jobs", "old").startsWith("Zeppelin refused the login of dev."))
            assertEquals(listOf("old"), passwords.toList())

            read("zeppelin.notes", "new")
            assertEquals(listOf("old", "new"), passwords.toList())
            // A connection test sends this method. The user asks for a new try there.
            read("zeppelin.check", "new")
            assertEquals(listOf("old", "new", "new"), passwords.toList())
        } finally {
            pool.shutdown()
        }
    }

    /** Starts a server that stands for one local port of an SSH tunnel to [realHost]. */
    private fun tunnelTo(realHost: String, passwords: MutableCollection<String>, accepts: () -> Boolean = { false }): Map<String, Any> {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/") { exchange ->
            val isLogin = exchange.requestURI.path == "/api/login"
            if (isLogin) passwords.add(exchange.requestBody.readBytes().decodeToString().substringAfter("password="))
            if (isLogin && accepts()) exchange.responseHeaders.add("Set-Cookie", "JSESSIONID=abc; Path=/")
            val hasSession = exchange.requestHeaders.getFirst("Cookie").orEmpty().contains("JSESSIONID=abc")
            val reply = """{"status":"OK","body":[]}""".toByteArray()
            val status = if (isLogin) (if (accepts()) 200 else 403) else (if (hasSession) 200 else 401)
            exchange.sendResponseHeaders(status, reply.size.toLong())
            exchange.responseBody.use { it.write(reply) }
        }
        server.start()
        servers.add(server)
        val port = server.address.port
        return mapOf("url" to "http://127.0.0.1:$port", "tunnelHosts" to mapOf("$port" to realHost),
            "zeppelinUser" to "dev", "zeppelinPassword" to "old")
    }

    @Test
    fun `a refused password does not go out again when the tunnel gets a different local port`() {
        val passwords = java.util.concurrent.ConcurrentLinkedQueue<String>()
        repeat(2) {
            val message = call("zeppelin.notes", tunnelTo("reopened.test:8080", passwords)).at("/error/message").asText()
            assertTrue(message.startsWith("Zeppelin refused the login of dev."), message)
        }
        assertEquals(listOf("old"), passwords.toList())
    }

    @Test
    fun `a successful connection test through its own tunnel lets the notebook log in again`() {
        val passwords = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val isUnlocked = java.util.concurrent.atomic.AtomicBoolean()
        val notebook = tunnelTo("unlocked.test:8080", passwords, isUnlocked::get)
        assertTrue(call("zeppelin.notes", notebook).has("error"))
        isUnlocked.set(true)
        val test = call("zeppelin.check", tunnelTo("unlocked.test:8080", passwords, isUnlocked::get))
        assertTrue(test.has("result"), test.toString())
        val notes = call("zeppelin.notes", notebook)
        assertTrue(notes.has("result"), notes.toString())
        assertEquals(3, passwords.size)
    }

    @Test
    fun `two servers behind tunnels keep separate refusals`() {
        val passwords = java.util.concurrent.ConcurrentLinkedQueue<String>()
        for (host in listOf("one.test:8080", "two.test:8080")) call("zeppelin.notes", tunnelTo(host, passwords))
        assertEquals(2, passwords.size)
    }

    @Test
    fun `a refused zeppelin login names the user and asks to check the password`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/") { exchange ->
            exchange.sendResponseHeaders(if (exchange.requestURI.path == "/api/login") 403 else 401, -1)
            exchange.close()
        }
        server.start()
        servers.add(server)
        val res = call("zeppelin.version", mapOf(
            "url" to "http://127.0.0.1:${server.address.port}", "zeppelinUser" to "dev", "zeppelinPassword" to "old"))
        assertEquals("Zeppelin refused the login of dev. Check the user name and the password in the connection settings. " +
            "Use Test connection to try the same password again.",
            res.at("/error/message").asText())
    }

    @Test
    fun `a note without permission gives the reason of zeppelin after one login and one repeat`() {
        val paths = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/") { exchange ->
            val path = exchange.requestURI.path
            paths.add(path)
            val reply = """{"status":"FORBIDDEN","message":"You cannot read this note"}""".toByteArray()
            exchange.sendResponseHeaders(if (path == "/api/login") 200 else 403, reply.size.toLong())
            exchange.responseBody.use { it.write(reply) }
        }
        server.start()
        servers.add(server)
        val expected = listOf("/api/notebook/n", "/api/login", "/api/notebook/n")
        repeat(2) {
            paths.clear()
            val res = call("zeppelin.note.get", mapOf("url" to "http://127.0.0.1:${server.address.port}",
                "noteId" to "n", "zeppelinUser" to "dev", "zeppelinPassword" to "secret"))
            assertEquals("You cannot read this note (HTTP 403)", res.at("/error/message").asText())
            assertEquals(expected, paths.toList())
        }
    }

    /** Starts a server that accepts each login and refuses each other request with [status]. */
    private fun refusingServer(status: Int, passwords: MutableCollection<String> = mutableListOf()): Map<String, Any> {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/") { exchange ->
            val isLogin = exchange.requestURI.path == "/api/login"
            if (isLogin) passwords.add(exchange.requestBody.readBytes().decodeToString().substringAfter("password="))
            exchange.sendResponseHeaders(if (isLogin) 200 else status, -1)
            exchange.close()
        }
        server.start()
        servers.add(server)
        return mapOf("url" to "http://127.0.0.1:${server.address.port}",
            "zeppelinUser" to "user1", "zeppelinPassword" to "secret")
    }

    @Test
    fun `a user without permission gets a clear message after a successful login`() {
        for (status in listOf(401, 403)) {
            val res = call(Methods.ZEPPELIN_REPOSITORY_LIST, refusingServer(status))
            assertEquals("The Zeppelin user \"user1\" does not have permission for this. " +
                "An administrator of Zeppelin can give the permission.", res.at("/error/message").asText())
        }
    }

    private fun shiroServer(logins: java.util.concurrent.atomic.AtomicInteger): HttpServer {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/login") { exchange ->
            logins.incrementAndGet()
            exchange.responseHeaders.add("Set-Cookie", "JSESSIONID=abc; Path=/")
            exchange.sendResponseHeaders(200, -1)
            exchange.close()
        }
        server.createContext("/api/notebook") { exchange ->
            val cookie = exchange.requestHeaders.getFirst("Cookie") ?: ""
            if (cookie.contains("JSESSIONID=abc")) {
                val bytes = """{"status":"OK","body":[{"id":"2A94M5J1Z","path":"/demo"}]}""".toByteArray()
                exchange.sendResponseHeaders(200, bytes.size.toLong())
                exchange.responseBody.use { it.write(bytes) }
            } else {
                exchange.responseHeaders.add("Location", "/api/login")
                exchange.sendResponseHeaders(302, -1)
            }
            exchange.close()
        }
        server.start()
        servers.add(server)
        return server
    }

    @Test
    fun `zeppelin logs in when the server redirects to the login page`() {
        val logins = java.util.concurrent.atomic.AtomicInteger(0)
        val server = shiroServer(logins)
        val res = call("zeppelin.notes", mapOf(
            "url" to "http://127.0.0.1:${server.address.port}",
            "zeppelinUser" to "dev", "zeppelinPassword" to "secret",
        ))
        assertEquals("2A94M5J1Z", res.at("/result/0/id").asText(), res.toString())
        assertEquals(1, logins.get())
    }

    @Test
    fun `anonymous zeppelin gets a clear error when the server redirects to the login page`() {
        val logins = java.util.concurrent.atomic.AtomicInteger(0)
        val server = shiroServer(logins)
        val res = call("zeppelin.notes", mapOf(
            "url" to "http://127.0.0.1:${server.address.port}", "zeppelinAnonymous" to true))
        val message = res.at("/error/message").asText()
        assertTrue(message.contains("Zeppelin requires a login"), res.toString())
        assertEquals(0, logins.get())
    }

    @Test
    fun `anonymous zeppelin does not attempt a login`() {
        val logins = java.util.concurrent.atomic.AtomicInteger(0)
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/login") { exchange ->
            logins.incrementAndGet()
            exchange.sendResponseHeaders(200, -1)
            exchange.close()
        }
        server.createContext("/api/version") { exchange ->
            val bytes = """{"status":"OK","body":{"version":"0.12.1"}}""".toByteArray()
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
            exchange.close()
        }
        server.start()
        servers.add(server)
        val res = call("zeppelin.version", mapOf(
            "url" to "http://127.0.0.1:${server.address.port}", "zeppelinAnonymous" to true))
        assertEquals("0.12.1", res.at("/result/version").asText(), res.toString())
        assertEquals(0, logins.get())
    }

    @Test
    fun `two users of one server do not share a session`() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/login") { exchange ->
            val user = Regex("userName=(\\w+)").find(exchange.requestBody.readBytes().decodeToString())!!.groupValues[1]
            exchange.responseHeaders.add("Set-Cookie", "JSESSIONID=$user; Path=/")
            exchange.sendResponseHeaders(200, -1)
            exchange.close()
        }
        server.createContext("/api/version") { exchange ->
            val user = exchange.requestHeaders.getFirst("Cookie")?.substringAfter("JSESSIONID=")
            val bytes = """{"status":"OK","body":{"version":"$user"}}""".toByteArray()
            exchange.sendResponseHeaders(if (user == null) 401 else 200, if (user == null) -1 else bytes.size.toLong())
            if (user != null) exchange.responseBody.use { it.write(bytes) }
            exchange.close()
        }
        server.start()
        servers.add(server)
        fun sessionOf(user: String) = call("zeppelin.version", mapOf(
            "url" to "http://127.0.0.1:${server.address.port}", "zeppelinUser" to user, "zeppelinPassword" to "x",
        )).at("/result/version").asText()
        assertEquals("alice", sessionOf("alice"))
        assertEquals("bob", sessionOf("bob"))
        assertEquals("alice", sessionOf("alice"))
    }

    /** A server with the Shiro template of Zeppelin: all users can read the version, and each other path needs a session. */
    private inner class ShiroTemplateServer(@Volatile var password: String) {
        val passwords = java.util.concurrent.ConcurrentLinkedQueue<String>()
        private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        private val url = "http://127.0.0.1:${server.address.port}"

        init {
            server.createContext("/api/") { exchange ->
                val path = exchange.requestURI.path
                val hasSession = exchange.requestHeaders.getFirst("Cookie").orEmpty().contains("JSESSIONID=abc")
                val status = when {
                    path == "/api/login" -> logIn(exchange)
                    path == "/api/version" || hasSession -> 200
                    else -> 302
                }
                val body = when (path) {
                    "/api/version" -> """{"version":"0.10.1"}"""
                    "/api/security/ticket" -> """{"principal":"dev","ticket":"t","roles":"[]"}"""
                    else -> "[]"
                }
                val reply = """{"status":"OK","body":$body}""".toByteArray()
                exchange.sendResponseHeaders(status, reply.size.toLong())
                exchange.responseBody.use { it.write(reply) }
            }
            server.start()
            servers.add(server)
        }

        private fun logIn(exchange: com.sun.net.httpserver.HttpExchange): Int {
            val sent = exchange.requestBody.readBytes().decodeToString().substringAfter("password=")
            passwords.add(sent)
            if (sent != password) return 403
            exchange.responseHeaders.add("Set-Cookie", "JSESSIONID=abc; Path=/")
            return 200
        }

        fun callAs(method: String, password: String) =
            call(method, mapOf("url" to url, "zeppelinUser" to "dev", "zeppelinPassword" to password))

        fun callAnonymous(method: String) = call(method, mapOf("url" to url, "zeppelinAnonymous" to true))

        fun callWithoutUser(method: String) = call(method, mapOf("url" to url))
    }

    @Test
    fun `a check refuses a wrong password while an old session is open`() {
        val server = ShiroTemplateServer("right")
        assertTrue(server.callAs("zeppelin.notes", "right").has("result"))
        val check = server.callAs("zeppelin.check", "wrong")
        assertTrue(check.at("/error/message").asText().startsWith("Zeppelin refused the login of dev."), check.toString())
        assertEquals(listOf("right", "wrong"), server.passwords.toList())
    }

    @Test
    fun `a check without a user fails when the server needs a login`() {
        val server = ShiroTemplateServer("right")
        val anonymous = server.callAnonymous("zeppelin.check")
        assertTrue(anonymous.at("/error/message").asText().startsWith("Zeppelin requires a login."), anonymous.toString())
        val withoutUser = server.callWithoutUser("zeppelin.check")
        assertEquals("Zeppelin login failed: no user name configured",
            withoutUser.at("/error/message").asText(), withoutUser.toString())
        assertTrue(server.passwords.isEmpty())
    }

    @Test
    fun `a check sends a refused password again and the notebook then works`() {
        val server = ShiroTemplateServer("locked")
        assertTrue(server.callAs("zeppelin.notes", "right").has("error"))
        server.password = "right"
        val check = server.callAs("zeppelin.check", "right")
        assertEquals("0.10.1", check.at("/result/version").asText(), check.toString())
        val notes = server.callAs("zeppelin.notes", "right")
        assertTrue(notes.has("result"), notes.toString())
        assertEquals(listOf("right", "right"), server.passwords.toList())
    }

    @Test
    fun `a check sends a correct password one time`() {
        val server = ShiroTemplateServer("right")
        val check = server.callAs("zeppelin.check", "right")
        assertEquals("0.10.1", check.at("/result/version").asText(), check.toString())
        assertEquals(listOf("right"), server.passwords.toList())
    }

    @Test
    fun `a check sends a correct password one time when the user has no permission`() {
        val passwords = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val check = call("zeppelin.check", refusingServer(403, passwords))
        assertTrue(check.at("/error/message").asText().startsWith("The Zeppelin user \"user1\" does not have permission"),
            check.toString())
        assertEquals(listOf("secret"), passwords.toList())
    }
}
