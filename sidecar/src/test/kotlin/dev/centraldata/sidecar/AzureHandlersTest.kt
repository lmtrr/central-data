package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.Headers
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.AzureUploadHandler
import dev.centraldata.sidecar.handlers.Transfers
import dev.centraldata.sidecar.handlers.registerAzure
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.PrintStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.URI
import java.security.MessageDigest
import java.time.Duration
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

private const val ACCOUNT = "account"
private const val ACCOUNT_KEY = "dmVyeS1zZWNyZXQtdmFsdWU="
private const val SIGNATURE = "c2lnbmF0dXJl%2Bx%3D"
private const val SAS = "sv=2021-12-02&sr=c&sp=racwdl&sig=$SIGNATURE"
private val RETRY_DELAY = Duration.ofMillis(1)
private const val MB = 1024L * 1024L
private const val TRANSFER_ID = "delete-1"
private const val DELETE_THREADS = 8
private const val MARKER = "<Metadata><hdi_isfolder>true</hdi_isfolder></Metadata>"

class AzureHandlersTest {
    @TempDir lateinit var dir: File

    private val mapper = ObjectMapper().registerKotlinModule()
    private val notifications = CopyOnWriteArrayList<JsonNode>()
    private val transfers = Transfers(mapper, { _, params -> notifications.add(params) }, Duration.ZERO)
    private val dispatcher = Dispatcher(mapper).also { registerAzure(it, mapper, transfers, RETRY_DELAY) }
    private val requests = CopyOnWriteArrayList<Request>()
    private var server: HttpServer? = null

    private data class Request(val method: String, val path: String, val query: Map<String, String>, val uri: String,
        val headers: Headers, val body: String) {
        val name = path.substringAfterLast('/')
        fun header(name: String): String? = headers.getFirst(name)
    }

    @AfterEach
    fun stop() {
        server?.stop(0)
    }

    private fun serve(answer: HttpExchange.(Request) -> Unit) {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                val uri = exchange.requestURI
                val query = uri.query.orEmpty().split("&").filter { it.isNotEmpty() }
                    .associate { it.substringBefore("=") to it.substringAfter("=", "") }
                val request = Request(exchange.requestMethod, uri.path, query, uri.toString(), exchange.requestHeaders,
                    exchange.requestBody.readBytes().decodeToString())
                requests += request
                exchange.use { it.answer(request) }
            }
            start()
        }
    }

    private fun HttpExchange.reply(status: Int, body: String = "", vararg headers: Pair<String, String>) =
        reply(status, body.toByteArray(), *headers)

    private fun HttpExchange.reply(status: Int, body: ByteArray, vararg headers: Pair<String, String>) {
        responseHeaders.add("x-ms-request-id", "1")
        replyWithoutId(status, body, *headers)
    }

    /** An answer that does not come from Azure. */
    private fun HttpExchange.replyWithoutId(status: Int, body: ByteArray, vararg headers: Pair<String, String>) {
        for ((name, value) in headers) responseHeaders.add(name, value)
        // The value -1 means that the answer has no body.
        sendResponseHeaders(status, if (body.isEmpty()) -1 else body.size.toLong())
        if (body.isNotEmpty()) responseBody.write(body)
    }

    private fun HttpExchange.refuse(status: Int, code: String, message: String = "No.") {
        val body = "<?xml version=\"1.0\" encoding=\"utf-8\"?><Error><Code>$code</Code><Message>$message\nRequestId:1\nTime:2</Message></Error>"
        reply(status, if (requestMethod == "HEAD") "" else body, "x-ms-error-code" to code, "Content-Type" to "application/xml")
    }

    private fun HttpExchange.replyHead(size: Long, etag: String = "\"v1\"", vararg headers: Pair<String, String>) =
        reply(200, "", "Content-Length" to size.toString(), "ETag" to etag, "x-ms-blob-type" to "BlockBlob", *headers)

    private fun HttpExchange.replyRange(content: ByteArray, size: Long = content.size.toLong(), etag: String = "\"v1\"") =
        reply(206, content, "Content-Range" to "bytes 0-${content.size - 1}/$size", "ETag" to etag, "x-ms-blob-type" to "BlockBlob")

    private fun HttpExchange.replyList(content: String, next: String = "") = reply(200, """<?xml version="1.0" encoding="utf-8"?>
        <EnumerationResults ServiceEndpoint="http://x/" ContainerName="box"><Blobs>$content</Blobs><NextMarker>$next</NextMarker></EnumerationResults>""",
        "Content-Type" to "application/xml")

    private fun blob(name: String, size: Int = 0, day: Int = 1, extra: String = "") =
        """<Blob><Name>$name</Name><Properties><Last-Modified>Mon, 0$day Jan 2024 00:00:00 GMT</Last-Modified><Etag>v1</Etag>
            <Content-Length>$size</Content-Length><BlobType>BlockBlob</BlobType><AccessTier>Cool</AccessTier></Properties>$extra</Blob>"""

    private fun folder(path: String) = "<BlobPrefix><Name>$path</Name></BlobPrefix>"

    private fun call(method: String, vararg extra: Pair<String, Any>): JsonNode {
        val params = mapOf("container" to "box", "endpoint" to "http://127.0.0.1:${server?.address?.port ?: 1}/$ACCOUNT",
            "username" to ACCOUNT, "password" to ACCOUNT_KEY) + extra
        val request = mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params)
        return mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(request))))
    }

    private fun result(method: String, vararg extra: Pair<String, Any>): JsonNode {
        val response = call(method, *extra)
        return requireNotNull(response.get("result")?.takeIf { !it.isNull }) { response.toString() }
    }

    private fun failure(method: String, vararg extra: Pair<String, Any>): String {
        val response = call(method, *extra)
        return requireNotNull(response.at("/error/message").textValue()) { response.toString() }
    }

    private fun operations() = requests.map { "${it.method} ${it.name}" }

    @Test
    fun `list gives the folders and files of one level without the folder markers`() {
        serve {
            replyList(blob("data/") + blob("data/a.txt", 3) + blob("data/raw", extra = MARKER) + folder("data/raw/"), "page-2")
        }
        val page = result("azure.list", "prefix" to "data/")
        assertEquals(mapper.readTree("""{"folders":[{"name":"raw","path":"data/raw/"}],
            "objects":[{"name":"a.txt","key":"data/a.txt","size":3,"lastModified":"2024-01-01T00:00:00Z","storageClass":"Cool"}],
            "nextToken":"page-2"}"""), page)
        val request = requests.single()
        assertEquals("/$ACCOUNT/box", request.path)
        assertEquals(listOf("container", "list", "/", "data/", "1000", "metadata"),
            listOf("restype", "comp", "delimiter", "prefix", "maxresults", "include").map { request.query[it] })
        assertTrue(request.header("Authorization")!!.startsWith("SharedKey $ACCOUNT:"))
    }

    @Test
    fun `list shows a folder marker without content as a folder`() {
        serve { replyList(blob("data/empty", extra = MARKER) + blob("data/raw", extra = MARKER) + folder("data/raw/")) }
        val page = result("azure.list", "prefix" to "data/")
        assertEquals(mapper.readTree("""[{"name":"empty","path":"data/empty/"},{"name":"raw","path":"data/raw/"}]"""), page["folders"])
        assertEquals(0, page["objects"].size())
    }

    @Test
    fun `list follows empty pages and continues from a token`() {
        serve {
            when (it.query["marker"]) {
                "page-1" -> replyList("", "page-2")
                "page-2" -> replyList(blob("data/", extra = MARKER), "page-3")
                else -> replyList(blob("data/a.txt", 3))
            }
        }
        val page = result("azure.list", "prefix" to "data/", "startsWith" to "a", "continuationToken" to "page-1")
        assertEquals(listOf("a.txt"), page["objects"].map { it["name"].asText() })
        assertTrue(page["nextToken"].isNull)
        assertEquals(listOf("page-1", "page-2", "page-3"), requests.map { it.query["marker"] })
        assertEquals(setOf("data/a"), requests.map { it.query["prefix"] }.toSet())
    }

    @Test
    fun `list stops after 20 empty pages and gives the token of the next page`() {
        serve { replyList("", "${requests.size + 1}") }
        assertEquals("21", result("azure.list")["nextToken"].asText())
        assertEquals(20, requests.size)
    }

    @Test
    fun `a folder size adds up the blobs of all levels and pages without the folder markers`() {
        serve {
            if (it.query["marker"] == "page-2") replyList(blob("data/x/c", 4, day = 2))
            else replyList(blob("data/", day = 9) + blob("data/a", 1) + blob("data/b", 2, day = 3) + blob("data/x", day = 9, extra = MARKER), "page-2")
        }
        assertEquals(mapper.readTree("""{"objects":3,"bytes":7,"lastModified":"2024-01-03T00:00:00Z","nextToken":null}"""),
            result("azure.folderSize", "prefix" to "data/"))
        assertTrue(requests.all { it.query["prefix"] == "data/" && "delimiter" !in it.query })
    }

    @Test
    fun `a missing login or container is an invalid parameter`() {
        for ((name, label) in listOf("username" to "storage account", "password" to "account key or the SAS token", "container" to "container")) {
            val error = call("azure.list", name to " ")["error"]
            assertEquals(RpcErrorCodes.INVALID_PARAMS, error["code"].asInt())
            assertEquals("The $label is missing. Add it to the connection.", error["message"].asText())
        }
        assertEquals("The account key is not valid. Enter an account key or a SAS token.", failure("azure.list", "password" to "no key"))
    }

    @Test
    fun `an endpoint that the app cannot use is an invalid parameter`() {
        val messages = listOf("127.0.0.1:10000", "https://$ACCOUNT.blob.example.com/?$SAS", "http://127.0.0.1:10000",
            "https://$ACCOUNT.blob.core.windows.net/box").map { failure("azure.list", "endpoint" to it) }
        assertEquals(listOf("The endpoint must be an http or https URL",
            "The endpoint must not contain a login. Enter the SAS token as the password.",
            "An endpoint with a port must end with /$ACCOUNT",
            "The endpoint must not contain the container or a different path"), messages)
    }

    @Test
    fun `the default endpoint is the address of the storage account`() {
        val url = result("azure.link", "key" to "a.txt", "endpoint" to "")["url"].asText()
        assertTrue(url.startsWith("https://$ACCOUNT.blob.core.windows.net/box/a.txt?"), url)
    }

    @Test
    fun `a failure shows the code and the first line of the message`() {
        serve { refuse(404, "ContainerNotFound", "The specified container does not exist.") }
        assertEquals("ContainerNotFound: The specified container does not exist.", failure("azure.list"))
    }

    @Test
    fun `a failure shows no part of a SAS token in the answer or in the log`() {
        val log = ByteArrayOutputStream()
        val stderr = System.err
        System.setErr(PrintStream(log, true))
        try {
            serve { refuse(400, "InvalidInput", "Bad request ${it.uri.replace("&", "&amp;")} ${it.query["sig"]}") }
            val messages = listOf(failure("azure.list", "password" to "?$SAS"),
                failure("azure.download", "password" to SAS, "key" to "a", "dest" to File(dir, "a").path))
            assertEquals(SIGNATURE, requests.first().uri.substringAfter("sig=").substringBefore("&"))
            for (text in messages + log.toString()) {
                assertFalse(text.contains("c2lnbmF0dXJl"), text)
            }
            assertTrue(messages.all { it.startsWith("InvalidInput: Bad request") }, messages.toString())
        } finally {
            System.setErr(stderr)
        }
    }

    @Test
    fun `an account key that ends like a SAS token stays out of the URL`() {
        serve { replyList("") }
        result("azure.list", "password" to "AAAAAAAsig==")
        assertTrue(requests.single().header("Authorization")!!.startsWith("SharedKey $ACCOUNT:"))
        assertFalse(requests.single().uri.contains("sig="))
    }

    @Test
    fun `a wrong key gives a short message`() {
        serve { refuse(403, "AuthenticationFailed", "Server failed to authenticate the request.") }
        assertEquals("AuthenticationFailed: The server refused the login. Check the storage account and the account key, or make a new SAS token.",
            failure("azure.preview", "key" to "a.csv"))
    }

    @Test
    fun `a server that does not answer or does not exist gives a short message in a short time`() {
        val start = System.nanoTime()
        assertEquals("Cannot connect to 127.0.0.1:1", failure("azure.list"))
        assertTrue(System.nanoTime() - start < Duration.ofSeconds(5).toNanos())
        serve { Thread.sleep(3000) }
        assertEquals("Azure did not answer in 1 s", failure("azure.list", "timeoutSec" to 1))
    }

    @Test
    fun `an answer of a different server is a clear failure and not the content of a file`() {
        val page = "<html>Log in</html>".toByteArray()
        for (status in listOf(200, 302, 404)) {
            requests.clear()
            serve { replyWithoutId(status, page, "Content-Type" to "text/html", "Location" to "https://login.example.com/?sig=abc") }
            val address = "127.0.0.1:${server!!.address.port}"
            val expected = "$address answered with HTTP $status, but it is not Azure Blob Storage. " +
                "Check the endpoint. A proxy or a login page can also give this answer."
            val key = "key" to "a.txt"
            val source = "source" to File(dir, "new.txt").apply { writeText("new") }.path
            val messages = listOf(failure("azure.list"), failure("azure.read", key), failure("azure.delete", key),
                failure("azure.download", key, "dest" to File(dir, "a").path), failure("azure.upload", key, source),
                failure("azure.deleteFolder", "prefix" to "data/"))
            assertEquals(List(messages.size) { expected }, messages)
            // A new try gives the same answer.
            assertEquals(messages.size, requests.size)
            stop()
        }
    }

    @Test
    fun `a failure of a gateway gives its status after the retries`() {
        serve { replyWithoutId(503, "<html>Unavailable</html>".toByteArray(), "Content-Type" to "text/html") }
        val message = failure("azure.list")
        assertTrue(message.startsWith("127.0.0.1:${server!!.address.port} answered with HTTP 503, but"), message)
        assertTrue(requests.size > 1)
    }

    @Test
    fun `a server that closes the connection gives a clear message`() {
        ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { socket ->
            thread(isDaemon = true) { runCatching { while (true) socket.accept().close() } }
            val address = "127.0.0.1:${socket.localPort}"
            assertEquals("Cannot reach $address. The connection closed without an answer.",
                failure("azure.list", "endpoint" to "http://$address/$ACCOUNT"))
        }
    }

    @Test
    fun `a request goes to the HTTP proxy of the connection`() {
        serve { replyList(blob("a.txt", 3)) }
        val proxy = mapOf("mode" to "http", "host" to "127.0.0.1", "port" to server!!.address.port)
        val page = result("azure.list", "endpoint" to "http://azure.invalid", "proxy" to proxy)
        assertEquals("a.txt", page["objects"][0]["name"].asText())
        assertTrue(requests.single().uri.startsWith("http://azure.invalid/box?"), requests.single().uri)
    }

    @Test
    fun `read asks for a range and gives an empty text after the end`() {
        serve {
            if (it.header("x-ms-range") == "bytes=5-7") replyRange("abé".toByteArray().copyOf(3))
            else refuse(416, "InvalidRange", "The range is not valid.")
        }
        assertEquals(mapper.readTree("""{"offset":5,"bytes":2,"binary":false,"text":"ab"}"""),
            result("azure.read", "key" to "dir/a b%+é.txt", "offset" to 5, "length" to 3))
        assertEquals("/$ACCOUNT/box/dir/a b%+é.txt", requests.single().path)
        assertEquals(mapper.readTree("""{"offset":9,"bytes":0,"binary":false,"text":""}"""),
            result("azure.read", "key" to "a.txt", "offset" to 9))
    }

    @Test
    fun `preview reads the rows of a small file and only the start of a large one`() {
        var size = 0L
        val block = "id,name\n".plus("1,a\n".repeat(MB.toInt())).toByteArray().copyOf(MB.toInt())
        serve { if (it.method == "HEAD") replyHead(size) else replyRange(if (size > MB) block else "id,name\n1,a\n".toByteArray()) }
        size = 12
        assertEquals("""[["1","a"]]""", result("azure.preview", "key" to "t.csv")["rows"].toString())
        size = 64 * MB + 1
        assertEquals("""[["1","a"],["1","a"]]""", result("azure.preview", "key" to "t.csv", "limit" to 2)["rows"].toString())
        assertEquals("bytes=0-${MB - 1}", requests.last().header("x-ms-range"))
    }

    @Test
    fun `a preview does not mix two versions of a file`() {
        for (size in listOf(12L, 64 * MB + 1)) {
            serve {
                when {
                    it.method == "HEAD" -> replyHead(size)
                    it.header("If-Match") == "\"v1\"" -> refuse(412, "ConditionNotMet")
                    else -> replyRange("id\n1\n".toByteArray())
                }
            }
            assertEquals("The file changed during the preview. Try again.", failure("azure.preview", "key" to "t.csv"))
            server?.stop(0)
        }
    }

    @Test
    fun `only a complete download replaces the old file`() {
        val dest = File(dir, "out.csv").apply { writeText("old contents") }
        serve { if (it.name == "a.csv") replyRange("new".toByteArray()) else refuse(404, "BlobNotFound", "The specified blob does not exist.") }
        assertEquals("BlobNotFound: The specified blob does not exist.", failure("azure.download", "key" to "b.csv", "dest" to dest.path))
        assertEquals("old contents", dest.readText())
        assertEquals(3L, result("azure.download", "key" to "a.csv", "dest" to dest.path)["bytes"].asLong())
        assertEquals("new", dest.readText())
        assertEquals(listOf(dest.name), dir.list()?.toList())
    }

    @Test
    fun `a temporary link reads one file for one hour and needs the account key`() {
        serve { reply(200, "content") }
        val url = result("azure.link", "key" to "a b/c+d.txt")["url"].asText()
        assertFalse(url.contains(ACCOUNT_KEY))
        assertEquals("content", URI(url).toURL().readText())
        val request = requests.single()
        assertEquals("/$ACCOUNT/box/a b/c+d.txt", request.path)
        assertEquals(listOf("r", "b", "2021-12-02"), listOf("sp", "sr", "sv").map { request.query[it] })
        val rest = Duration.between(java.time.Instant.now(), java.time.Instant.parse(request.query["se"]))
        assertTrue(rest in Duration.ofMinutes(59)..Duration.ofMinutes(60), rest.toString())
        assertEquals("A temporary link needs the account key, but this connection uses a SAS token.",
            failure("azure.link", "key" to "a", "password" to SAS))
    }

    private fun source(text: String) = File(dir, "a.csv").apply { writeText(text) }.path

    @Test
    fun `an upload sends the content and the content type, and the server refuses to replace a blob`() {
        serve {
            when {
                it.method == "HEAD" -> replyHead(4, headers = arrayOf("Content-MD5" to md5("id,2")))
                it.header("If-None-Match") == "*" -> refuse(409, "BlobAlreadyExists")
                else -> reply(201)
            }
        }
        val params = arrayOf<Pair<String, Any>>("key" to "data/a.csv", "source" to source("id,1"))
        assertEquals("data/a.csv already exists.", failure("azure.upload", *params))
        assertEquals(4L, result("azure.upload", *params, "overwrite" to true)["bytes"].asLong())
        val put = requests.last()
        assertEquals(listOf("PUT", "/$ACCOUNT/box/data/a.csv", "id,1", "text/csv", "BlockBlob"),
            listOf(put.method, put.path, put.body, put.header("x-ms-blob-content-type"), put.header("x-ms-blob-type")))
    }

    private fun md5(text: String): String =
        Base64.getEncoder().encodeToString(MessageDigest.getInstance("MD5").digest(text.toByteArray()))

    /** Makes the change but loses the answer. The SDK sends the request again, and then the blob exists. */
    private fun HttpExchange.loseAnswer(isSecond: Boolean) =
        if (isSecond) refuse(409, "BlobAlreadyExists") else refuse(500, "InternalError")

    @Test
    fun `an upload with a lost answer is complete`() {
        serve {
            if (it.method == "HEAD") replyHead(4, headers = arrayOf("Content-MD5" to md5("id,1")))
            else loseAnswer(isSecond = requests.size > 1)
        }
        assertEquals(4L, result("azure.upload", "key" to "a.csv", "source" to source("id,1"))["bytes"].asLong())
        assertEquals(listOf("PUT a.csv", "PUT a.csv", "HEAD a.csv"), operations())
    }

    @Test
    fun `an upload tells when it cannot know who made the blob`() {
        serve { if (it.method == "HEAD") refuse(403, "AuthorizationPermissionMismatch") else refuse(409, "BlobAlreadyExists") }
        assertEquals("a.csv already exists. The app cannot read it, so it is possible that it comes from this upload.",
            failure("azure.upload", "key" to "a.csv", "source" to source("id,1")))
    }

    // The real limits need a file of more than 64 MB.
    private fun useSmallBlocks() =
        dispatcher.register("azure.upload", AzureUploadHandler(mapper, blocksThreshold = 4, minBlockBytes = 4, retryDelay = RETRY_DELAY))

    @Test
    fun `a large file goes up in ordered blocks with one commit at the end`() {
        useSmallBlocks()
        serve { reply(201) }
        result("azure.upload", "key" to "a.csv", "source" to source("0123456789"), "overwrite" to true)
        val blocks = requests.dropLast(1)
        assertEquals(listOf("0123", "4567", "89"), blocks.map { it.body })
        assertTrue(blocks.all { it.query["comp"] == "block" })
        val commit = requests.last()
        assertEquals(listOf("blocklist", "text/csv"), listOf(commit.query["comp"], commit.header("x-ms-blob-content-type")))
        assertEquals(blocks.map { it.query["blockid"] },
            Regex("<Latest>(.*?)</Latest>").findAll(commit.body).map { it.groupValues[1] }.toList())
    }

    @Test
    fun `a blob that appears during a large upload stays`() {
        useSmallBlocks()
        serve {
            when {
                it.method == "HEAD" -> refuse(404, "BlobNotFound")
                it.method == "GET" -> replyBlocks(listOf("b3RoZXI="))
                it.header("If-None-Match") == "*" -> refuse(409, "BlobAlreadyExists")
                else -> reply(201)
            }
        }
        assertEquals("a.csv already exists.", failure("azure.upload", "key" to "a.csv", "source" to source("01234")))
        assertEquals("blocklist", requests.last().query["comp"])
    }

    private fun HttpExchange.replyBlocks(ids: List<String>) = reply(200, "<?xml version=\"1.0\" encoding=\"utf-8\"?><BlockList><CommittedBlocks>" +
        ids.joinToString("") { "<Block><Name>$it</Name><Size>4</Size></Block>" } + "</CommittedBlocks></BlockList>", "Content-Type" to "application/xml")

    @Test
    fun `a large upload with a lost answer to its commit is complete`() {
        useSmallBlocks()
        serve {
            when {
                it.method == "HEAD" -> refuse(404, "BlobNotFound")
                it.method == "GET" -> replyBlocks(requests.mapNotNull { block -> block.query["blockid"] })
                it.query["comp"] == "block" -> reply(201)
                else -> loseAnswer(isSecond = requests.count { sent -> sent.query["comp"] == "blocklist" } > 1)
            }
        }
        assertEquals(5L, result("azure.upload", "key" to "a.csv", "source" to source("01234"))["bytes"].asLong())
        assertEquals("committed", requests.last().query["blocklisttype"])
    }

    @Test
    fun `a new folder is an empty blob with a slash at the end and does not replace an existing one`() {
        var exists = false
        serve { if (exists && it.header("If-None-Match") == "*") refuse(409, "BlobAlreadyExists") else reply(201) }
        result("azure.mkdir", "key" to "data/new/")
        assertEquals(listOf("PUT", "/$ACCOUNT/box/data/new/", ""), requests.single().let { listOf(it.method, it.path, it.body) })
        exists = true
        assertEquals("data/new/ already exists.", failure("azure.mkdir", "key" to "data/new/"))
        assertEquals(RpcErrorCodes.INVALID_PARAMS, call("azure.mkdir", "key" to "data/new")["error"]["code"].asInt())
    }

    @Test
    fun `a new folder with a lost answer is complete only when the blob is empty`() {
        var head: HttpExchange.() -> Unit = { replyHead(0) }
        serve { if (it.method == "HEAD") head() else loseAnswer(isSecond = requests.size > 1) }
        result("azure.mkdir", "key" to "data/new/")
        assertEquals(listOf("PUT", "PUT", "HEAD"), requests.map { it.method })
        requests.clear()
        head = { replyHead(3) }
        assertEquals("data/new/ already exists.", failure("azure.mkdir", "key" to "data/new/"))
        requests.clear()
        head = { refuse(403, "AuthorizationPermissionMismatch") }
        assertEquals("data/new/ already exists. The app cannot read it, so it is possible that it comes from this request.",
            failure("azure.mkdir", "key" to "data/new/"))
    }

    @Test
    fun `delete removes one blob, but not a blob with snapshots`() {
        serve {
            when {
                it.name == "gone" -> refuse(404, "BlobNotFound")
                it.name == "kept" && it.header("x-ms-delete-snapshots") == null -> refuse(409, "SnapshotsPresent")
                else -> reply(202)
            }
        }
        result("azure.delete", "key" to "data/a.csv")
        result("azure.delete", "key" to "gone")
        assertEquals("SnapshotsPresent: The object has snapshots, and the app does not delete them. Delete the snapshots first.",
            failure("azure.delete", "key" to "kept"))
        assertEquals(RpcErrorCodes.INVALID_PARAMS, call("azure.delete", "key" to "")["error"]["code"].asInt())
        assertEquals(listOf("DELETE a.csv", "DELETE gone", "DELETE kept"), operations())
    }

    private fun serveFolder(delete: HttpExchange.(Request) -> Unit = { reply(202) }) = serve {
        when {
            it.method == "DELETE" -> delete(it)
            it.method == "HEAD" -> replyHead(0, headers = arrayOf("x-ms-meta-hdi_isfolder" to "true"))
            it.query["marker"] == "page-2" -> replyList(blob("data/x/c"))
            else -> replyList(blob("data/a") + blob("data/x", extra = MARKER) + blob("data/x/y", extra = MARKER) + blob("data/x/y/b"), "page-2")
        }
    }

    @Test
    fun `a folder delete follows all pages and deletes the folder markers last`() {
        serveFolder()
        assertEquals(3L, result("azure.deleteFolder", "prefix" to "data/")["deleted"].asLong())
        val deleted = requests.filter { it.method == "DELETE" }.map { it.path.removePrefix("/$ACCOUNT/box/") }
        assertEquals(setOf("data/a", "data/x/y/b"), deleted.take(2).toSet())
        assertEquals(listOf("data/x/c", "data/x/y", "data/x", "data"), deleted.drop(2))
    }

    @Test
    fun `a folder delete with an error names the blob and the number of deleted blobs`() {
        serveFolder { if (it.name == "c") refuse(403, "AuthorizationFailure", "Locked.") else reply(202) }
        assertEquals("The delete stopped after 2 objects. data/x/c: AuthorizationFailure: Locked.",
            failure("azure.deleteFolder", "prefix" to "data/"))
        assertTrue("DELETE x" !in operations())
        assertEquals(RpcErrorCodes.INVALID_PARAMS, call("azure.deleteFolder", "prefix" to "data")["error"]["code"].asInt())
    }

    private fun stopDelete() = assertTrue(transfers.stop(TRANSFER_ID))

    private val stoppableDelete = arrayOf<Pair<String, Any>>("prefix" to "data/", "transferId" to TRANSFER_ID)

    private fun stoppedMessage(): String {
        val error = call("azure.deleteFolder", *stoppableDelete)["error"]
        assertEquals(RpcErrorCodes.TRANSFER_STOPPED, error["code"].asInt())
        return error["message"].asText()
    }

    @Test
    fun `a stopped folder delete keeps the folder markers and gives the number of deleted blobs`() {
        serveFolder {
            if (it.name == "c") stopDelete()
            reply(202)
        }
        assertEquals("The app deleted 3 objects before the stop.", stoppedMessage())
        assertEquals(setOf("DELETE a", "DELETE b", "DELETE c"), operations().filter { it.startsWith("DELETE") }.toSet())
        assertEquals("""{"id":"$TRANSFER_ID","done":3,"total":null}""", notifications.last().toString())
    }

    @Test
    fun `a stopped folder delete starts no other blob and counts the blobs of all threads`() {
        serve {
            when (it.method) {
                "HEAD" -> refuse(404, "BlobNotFound")
                "GET" -> replyList((1..3 * DELETE_THREADS).joinToString("") { number -> blob("data/$number") })
                else -> {
                    stopDelete()
                    reply(202)
                }
            }
        }
        val message = stoppedMessage()
        val deleted = requests.count { it.method == "DELETE" }
        assertTrue(deleted <= DELETE_THREADS, "$deleted")
        assertEquals("The app deleted $deleted object${if (deleted == 1) "" else "s"} before the stop.", message)
    }

    @Test
    fun `a stop after the last blob does not fail the folder delete`() {
        serveFolder {
            if (it.name == "data") stopDelete()
            reply(202)
        }
        assertEquals(3L, result("azure.deleteFolder", *stoppableDelete)["deleted"].asLong())
        server?.stop(0)
        serve {
            when {
                it.method == "HEAD" -> refuse(404, "BlobNotFound")
                it.method == "DELETE" -> {
                    stopDelete()
                    reply(202)
                }
                it.query["marker"] == "page-2" -> replyList("")
                else -> replyList(blob("data/a"), "page-2")
            }
        }
        assertEquals(1L, result("azure.deleteFolder", *stoppableDelete)["deleted"].asLong())
    }

    @Test
    fun `a failure of a folder delete after a stop keeps its message`() {
        serveFolder {
            if (it.name == "c") {
                stopDelete()
                refuse(403, "AuthorizationFailure", "Locked.")
            } else reply(202)
        }
        assertEquals("The delete stopped after 2 objects. data/x/c: AuthorizationFailure: Locked.",
            failure("azure.deleteFolder", *stoppableDelete))
    }

    @Test
    fun `a delete of a folder without content deletes its marker`() {
        serve {
            when (it.method) {
                "HEAD" -> replyHead(0, headers = arrayOf("x-ms-meta-hdi_isfolder" to "true"))
                "DELETE" -> reply(202)
                else -> replyList("")
            }
        }
        result("azure.deleteFolder", "prefix" to "data/raw/")
        assertEquals("DELETE raw", operations().last())
    }

    @Test
    fun `a folder delete without read permission finds the marker of the folder in a list`() {
        serve {
            when {
                it.method == "HEAD" -> refuse(403, "AuthorizationPermissionMismatch")
                it.method == "DELETE" -> reply(202)
                it.query["prefix"] == "data/raw/" -> replyList(blob("data/raw/a"))
                it.query["marker"] == null -> replyList("", "page-2")
                else -> replyList(blob("data/raw", extra = MARKER) + blob("data/raw-2", extra = MARKER) + blob("data/raw/a"), "page-3")
            }
        }
        assertEquals(1L, result("azure.deleteFolder", "prefix" to "data/raw/")["deleted"].asLong())
        assertEquals(listOf("DELETE a", "DELETE raw"), operations().filter { it.startsWith("DELETE") })
        assertTrue(requests.none { it.query["marker"] == "page-3" })
    }

    @Test
    fun `a transfer and a folder delete wait longer for a busy server than a list`() {
        var refusals = 0
        serve {
            when {
                refusals-- > 0 -> refuse(503, "ServerBusy")
                it.method == "GET" && it.name == "a.csv" -> replyRange("id,1".toByteArray())
                it.method == "GET" -> replyList(blob("data/a"))
                it.method == "HEAD" -> refuse(404, "BlobNotFound")
                else -> reply(if (it.method == "PUT") 201 else 202)
            }
        }
        val source = source("id,1")
        for ((method, params) in listOf(
            "azure.upload" to arrayOf<Pair<String, Any>>("key" to "a.csv", "source" to source),
            "azure.download" to arrayOf("key" to "a.csv", "dest" to File(dir, "b.csv").path),
            "azure.deleteFolder" to arrayOf("prefix" to "data/"),
        )) {
            refusals = 4
            result(method, *params)
        }
        requests.clear()
        refusals = 4
        assertEquals("ServerBusy: No.", failure("azure.list"))
        assertEquals(3, requests.size)
    }

    private val rename = arrayOf<Pair<String, Any>>("key" to "data/old é.csv", "destination" to "data/new.csv")

    /** The copy is pending at first, and then it has the state [copyStatus]. */
    private fun serveRename(copyStatus: String = "success", copyId: String = "1", start: HttpExchange.(Request) -> Unit = {
        reply(202, "", "ETag" to "\"v9\"", "x-ms-copy-id" to "1", "x-ms-copy-status" to "pending")
    }, delete: HttpExchange.(Request) -> Unit = { reply(202) }) = serve {
        when {
            it.method == "PUT" -> start(it)
            it.method == "DELETE" -> delete(it)
            it.name == "new.csv" && operations().count { name -> name == "HEAD new.csv" } % 2 == 1 -> replyHead(3, "\"v9\"", "x-ms-copy-id" to copyId, "x-ms-copy-status" to "pending")
            it.name == "new.csv" -> replyHead(3, "\"v9\"", "x-ms-copy-id" to copyId, "x-ms-copy-status" to copyStatus,
                "x-ms-copy-status-description" to "500 InternalServerError")
            else -> replyHead(3, headers = arrayOf("x-ms-access-tier" to "Cool"))
        }
    }

    @Test
    fun `a rename waits for the copy with the tier and then deletes the old blob`() {
        serveRename()
        result("azure.rename", *rename)
        assertEquals(listOf("HEAD old é.csv", "PUT new.csv", "HEAD new.csv", "HEAD new.csv", "DELETE old é.csv"), operations())
        val copy = requests[1]
        assertEquals(listOf("\"v1\"", "*", "Cool"),
            listOf("x-ms-source-if-match", "If-None-Match", "x-ms-access-tier").map { copy.header(it) })
        assertEquals("http://127.0.0.1:${server!!.address.port}/$ACCOUNT/box/data%2Fold%20%C3%A9.csv", copy.header("x-ms-copy-source"))
        assertEquals("\"v1\"", requests.last().header("If-Match"))
    }

    @Test
    fun `the copy of a rename has the SAS token in the URL of the old blob`() {
        serveRename()
        result("azure.rename", *rename, "password" to "?$SAS")
        assertEquals(SAS, requests[1].header("x-ms-copy-source")!!.substringAfter("/box/data%2Fold%20%C3%A9.csv?"))
    }

    @Test
    fun `a rename keeps the old blob when the copy fails`() {
        serveRename(copyStatus = "failed")
        assertEquals("The copy data/new.csv is not complete (500 InternalServerError). The old object data/old é.csv stays. " +
            "Delete data/new.csv before you try again.", failure("azure.rename", *rename))
        assertTrue(requests.none { it.method == "DELETE" })
    }

    @Test
    fun `a rename does not replace a blob and does not copy a changed one`() {
        var code = "BlobAlreadyExists"
        serveRename(start = { refuse(if (code == "BlobAlreadyExists") 409 else 412, code) })
        assertEquals("data/new.csv already exists.", failure("azure.rename", *rename))
        code = "SourceConditionNotMet"
        assertEquals("A different program changed data/old é.csv during the rename. The old object stays. Try again.",
            failure("azure.rename", *rename))
        assertTrue(requests.none { it.method == "DELETE" })
    }

    @Test
    fun `a rename tells that the old blob stays when it changed or when its delete fails`() {
        var code = "ConditionNotMet"
        serveRename(delete = { if (code == "ConditionNotMet") refuse(412, code) else refuse(403, code, "Locked.") })
        assertEquals("The copy data/new.csv is complete, but the old object data/old é.csv changed in that time and stays.",
            failure("azure.rename", *rename))
        code = "AuthorizationFailure"
        assertEquals("The copy data/new.csv is complete, but the old object data/old é.csv stays. AuthorizationFailure: Locked.",
            failure("azure.rename", *rename))
    }

    @Test
    fun `a rename keeps the old blob when a different program replaces the copy`() {
        for (status in listOf("success", "failed")) {
            serveRename(copyStatus = status, copyId = "2")
            assertEquals("A different program changed data/new.csv during the rename. The old object data/old é.csv stays.",
                failure("azure.rename", *rename))
            server?.stop(0)
        }
        assertTrue(requests.none { it.method == "DELETE" })
    }

    /** The server makes the copy, but its answer is lost. The times fit to a copy that this rename made. */
    private fun serveLostCopy(source: String) = serve {
        when {
            it.method == "PUT" -> loseAnswer(isSecond = requests.count { sent -> sent.method == "PUT" } > 1)
            it.method == "DELETE" -> reply(202)
            it.name == "new.csv" -> replyHead(3, "\"v9\"", "x-ms-copy-id" to "1", "x-ms-copy-status" to "success",
                "x-ms-copy-source" to "http://127.0.0.1:${server!!.address.port}/$ACCOUNT/box/$source",
                "x-ms-creation-time" to "Tue, 01 Jan 2030 00:00:00 GMT")
            else -> replyHead(3, headers = arrayOf("Last-Modified" to "Mon, 01 Jan 2024 00:00:00 GMT"))
        }
    }

    @Test
    fun `a rename keeps the old blob after a conflict, also when the target is a copy of it`() {
        val doubt = "data/new.csv already exists. It is possible that it comes from this rename. The old object data/old é.csv is unchanged."
        val old = "data%2Fold%20%C3%A9.csv"
        val cases = listOf(old to doubt, "$old?snapshot=2024-01-01T00:00:00.0000000Z" to doubt,
            "data%2Fother.csv" to "data/new.csv already exists.")
        for ((source, message) in cases) {
            serveLostCopy(source)
            assertEquals(message, failure("azure.rename", *rename))
            server?.stop(0)
        }
        assertTrue(requests.none { it.method == "DELETE" })
    }
}
