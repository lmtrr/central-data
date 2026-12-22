package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList

private const val SECRET = "very-secret-value"
private const val MB = 1024L * 1024L

class S3HandlersTest {
    @TempDir lateinit var dir: File

    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val requests = CopyOnWriteArrayList<Request>()
    private var server: HttpServer? = null

    private data class Request(val method: String, val path: String, val query: String, val range: String?, val auth: String?,
        val sessionToken: String?)

    @AfterEach
    fun stop() {
        server?.stop(0)
        System.clearProperty("aws.accessKeyId")
        System.clearProperty("aws.secretAccessKey")
        System.clearProperty("aws.sharedCredentialsFile")
    }

    private fun serve(answer: (HttpExchange) -> Unit) {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                requests += Request(exchange.requestMethod, exchange.requestURI.path, exchange.requestURI.query.orEmpty(),
                    exchange.requestHeaders.getFirst("Range"), exchange.requestHeaders.getFirst("Authorization"),
                    exchange.requestHeaders.getFirst("X-Amz-Security-Token"))
                exchange.use(answer)
            }
            start()
        }
    }

    private fun HttpExchange.reply(status: Int, body: ByteArray) {
        // The value -1 means that the answer has no body.
        sendResponseHeaders(status, if (body.isEmpty()) -1 else body.size.toLong())
        if (body.isNotEmpty()) responseBody.write(body)
    }

    private fun HttpExchange.reply(status: Int, body: String) = reply(status, body.toByteArray())

    private fun HttpExchange.replySize(size: Long) {
        responseHeaders.add("Content-Length", size.toString())
        sendResponseHeaders(200, -1)
    }

    private fun error(code: String, message: String) = "<Error><Code>$code</Code><Message>$message</Message></Error>"

    private fun listing(content: String) =
        """<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>my-bucket</Name>$content</ListBucketResult>"""

    private fun call(method: String, vararg extra: Pair<String, Any>): JsonNode {
        val params = mapOf("bucket" to "my-bucket", "region" to "us-east-1",
            "endpoint" to "http://127.0.0.1:${server?.address?.port ?: 1}",
            "username" to "AKIDTEST", "password" to SECRET) + extra
        val request = mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params)
        return mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(request))))
    }

    private fun result(method: String, vararg extra: Pair<String, Any>): JsonNode {
        val response = call(method, *extra)
        return requireNotNull(response.get("result")?.takeIf { !it.isNull }) { response.toString() }
    }

    private fun failure(method: String, vararg extra: Pair<String, Any>): String =
        call(method, *extra).get("error").get("message").asText()

    @Test
    fun `list gives the folders and objects of one level without the folder marker`() {
        serve {
            it.reply(200, listing("""<IsTruncated>false</IsTruncated>
                <Contents><Key>data/</Key><Size>0</Size></Contents>
                <Contents><Key>data/a.txt</Key><LastModified>2024-01-01T00:00:00.000Z</LastModified><Size>3</Size>
                <StorageClass>STANDARD</StorageClass></Contents>
                <CommonPrefixes><Prefix>data/raw/</Prefix></CommonPrefixes>"""))
        }
        val page = result("s3.list", "prefix" to "data/")
        assertEquals("/my-bucket", requests.single().path)
        val query = requests.single().query.split("&")
        assertTrue(query.containsAll(listOf("delimiter=/", "prefix=data/", "max-keys=1000")), query.toString())
        assertEquals(mapper.readTree("""{"folders":[{"name":"raw","path":"data/raw/"}],
            "objects":[{"name":"a.txt","key":"data/a.txt","size":3,"lastModified":"2024-01-01T00:00:00Z","storageClass":"STANDARD"}],
            "nextToken":null}"""), page)
    }

    @Test
    fun `the bucket is a part of the host name when the server needs it`() {
        val url = result("s3.link", "key" to "a.txt", "endpoint" to "https://oss.example.com", "bucketInHost" to true)
        assertTrue(url["url"].asText().startsWith("https://my-bucket.oss.example.com/a.txt?"), url.toString())
    }

    @Test
    fun `a search by the start of a name keeps the full names`() {
        serve { it.reply(200, listing("<Contents><Key>data/a.txt</Key><Size>3</Size></Contents>")) }
        val page = result("s3.list", "prefix" to "data/", "startsWith" to "a.")
        assertTrue(requests.single().query.split("&").contains("prefix=data/a."), requests.single().query)
        assertEquals("a.txt", page["objects"][0]["name"].asText())
    }

    @Test
    fun `list continues from the token of the page before`() {
        serve {
            val more = !it.requestURI.query.contains("continuation-token=page-2")
            it.reply(200, listing(if (more) "<IsTruncated>true</IsTruncated><NextContinuationToken>page-2</NextContinuationToken>"
                else "<IsTruncated>false</IsTruncated>"))
        }
        assertEquals("page-2", result("s3.list").get("nextToken").asText())
        assertTrue(result("s3.list", "continuationToken" to "page-2").get("nextToken").isNull)
    }

    @Test
    fun `the keys of the connection sign the request, and no key means the default AWS chain`() {
        serve { it.reply(200, listing("<IsTruncated>false</IsTruncated>")) }
        System.setProperty("aws.accessKeyId", "AKIDCHAIN")
        System.setProperty("aws.secretAccessKey", "test")
        result("s3.list")
        result("s3.list", "username" to "", "password" to "")
        assertTrue(requests[0].auth.orEmpty().contains("Credential=AKIDTEST/"))
        assertTrue(requests[1].auth.orEmpty().contains("Credential=AKIDCHAIN/"))
    }

    private fun writeProfiles(text: String) {
        val file = File(dir, "credentials").apply { writeText(text) }
        System.setProperty("aws.sharedCredentialsFile", file.path)
    }

    @Test
    fun `a named profile signs the request with its keys and session token`() {
        serve { it.reply(200, listing("")) }
        writeProfiles("[default]\naws_access_key_id=AKIDDEFAULT\naws_secret_access_key=x\n" +
            "[staging]\naws_access_key_id=AKIDSTAGING\naws_secret_access_key=y\naws_session_token=token-1\n")
        call("s3.list", "username" to "", "password" to "", "profile" to "staging")
        assertTrue(requests.single().auth!!.contains("Credential=AKIDSTAGING/"), requests.single().auth)
        assertEquals("token-1", requests.single().sessionToken)
    }

    @Test
    fun `a profile that does not exist gives a message with its name`() {
        writeProfiles("[default]\naws_access_key_id=AKIDDEFAULT\naws_secret_access_key=x\n")
        val message = call("s3.list", "username" to "", "password" to "", "profile" to "missing")["error"]["message"].asText()
        assertEquals("The AWS profile \"missing\" has no usable credentials. Check its name, or sign in to it.", message)
    }

    @Test
    fun `one key without the other is an invalid parameter`() {
        for ((blank, name) in listOf("password" to "secret access key", "username" to "access key ID")) {
            val error = call("s3.list", blank to "").get("error")
            assertEquals(RpcErrorCodes.INVALID_PARAMS, error.get("code").asInt())
            assertTrue(error.get("message").asText().startsWith("The $name is missing"), error.toString())
        }
    }

    @Test
    fun `an endpoint that is not an http URL is an invalid parameter`() {
        for (endpoint in listOf("localhost:9000", "minio", "ftp://host")) {
            assertEquals("The endpoint must be an http or https URL", failure("s3.list", "endpoint" to endpoint))
        }
    }

    @Test
    fun `a failure shows the AWS code and message without the secret key`() {
        serve { it.reply(403, error("InvalidAccessKeyId", "The key does not exist.")) }
        assertEquals("InvalidAccessKeyId: The key does not exist.", failure("s3.list"))
    }

    @Test
    fun `a server that does not answer or does not exist gives a short message`() {
        val refused = failure("s3.list")
        assertTrue(refused.startsWith("The S3 request failed: ") && refused.contains("refused"), refused)
        serve { Thread.sleep(3000) }
        assertEquals("S3 did not answer in 1 s", failure("s3.list", "timeoutSec" to 1))
    }

    @Test
    fun `read asks for a range and does not cut a character`() {
        serve { it.reply(206, "abé".toByteArray().copyOf(3)) }
        val chunk = result("s3.read", "key" to "dir/a b.txt", "offset" to 5, "length" to 3)
        assertEquals("/my-bucket/dir/a b.txt", requests.single().path)
        assertEquals("bytes=5-7", requests.single().range)
        assertEquals(mapper.readTree("""{"offset":5,"bytes":2,"binary":false,"text":"ab"}"""), chunk)
    }

    @Test
    fun `read marks binary content`() {
        serve { it.reply(206, byteArrayOf(1, 0, 2)) }
        assertEquals(mapper.readTree("""{"offset":0,"bytes":3,"binary":true,"text":""}"""), result("s3.read", "key" to "a.bin"))
    }

    @Test
    fun `read gives an empty text for an empty object`() {
        serve { it.reply(416, error("InvalidRange", "The requested range is not satisfiable")) }
        assertEquals(mapper.readTree("""{"offset":0,"bytes":0,"binary":false,"text":""}"""), result("s3.read", "key" to "empty"))
    }

    @Test
    fun `read refuses a range out of the limits`() {
        for (range in listOf("offset" to -1, "length" to 0, "length" to 9 * MB)) {
            assertEquals(RpcErrorCodes.INVALID_PARAMS, call("s3.read", "key" to "a", range).get("error").get("code").asInt())
        }
    }

    @Test
    fun `preview reads the rows of a table file`() {
        val csv = "id,name\n1,a\n2,b\n"
        serve { if (it.requestMethod == "HEAD") it.replySize(csv.length.toLong()) else it.reply(200, csv) }
        val preview = result("s3.preview", "key" to "t.csv", "limit" to 1)
        assertEquals(listOf("id", "name"), preview.get("schema").map { it.get("name").asText() })
        assertEquals(1, preview.get("rows").size())
    }

    @Test
    fun `preview does not get an object that is larger than 64 MB`() {
        serve { it.replySize(64 * MB + 1) }
        assertEquals("The file is larger than 64 MB. Download it to see its content.", failure("s3.preview", "key" to "t.csv"))
        assertEquals(listOf("HEAD"), requests.map { it.method })
    }

    @Test
    fun `a failed size check without an error body gives a useful message`() {
        var status = 404
        serve { it.sendResponseHeaders(status, -1) }
        assertEquals("NoSuchKey: The specified key does not exist.", failure("s3.preview", "key" to "t.csv"))
        status = 403
        assertEquals("AccessDenied: The credentials do not give access", failure("s3.preview", "key" to "t.csv"))
    }

    @Test
    fun `a complete download replaces the old file`() {
        serve { it.reply(200, "new") }
        val dest = File(dir, "out.csv").apply { writeText("old contents") }
        assertEquals(3L, result("s3.download", "key" to "a.csv", "dest" to dest.path).get("bytes").asLong())
        assertEquals("new", dest.readText())
        assertEquals(listOf(dest.name), dir.list()?.toList())
    }

    @Test
    fun `a failed or partial download keeps the old file`() {
        val dest = File(dir, "out.csv").apply { writeText("old contents") }
        val answers = listOf<(HttpExchange) -> Unit>(
            { it.reply(404, error("NoSuchKey", "The key does not exist.")) },
            { it.sendResponseHeaders(200, 100); it.responseBody.write("part".toByteArray()); it.responseBody.flush() },
        )
        for (answer in answers) {
            serve(answer)
            val message = failure("s3.download", "key" to "a.csv", "dest" to dest.path)
            assertFalse(message.isBlank() || message.contains(SECRET), message)
            assertEquals("old contents", dest.readText())
            assertEquals(listOf(dest.name), dir.list()?.toList())
            server?.stop(0)
        }
    }

    @Test
    fun `a download to a folder that does not exist is an invalid parameter`() {
        val error = call("s3.download", "key" to "a", "dest" to File(dir, "no/out").path).get("error")
        assertEquals(RpcErrorCodes.INVALID_PARAMS, error.get("code").asInt())
    }

    @Test
    fun `a temporary link reads one object without the keys and shows no secret`() {
        serve { it.reply(200, "content") }
        val url = result("s3.link", "key" to "a b/c+d.txt")["url"].asText()
        assertTrue(url.contains("X-Amz-Expires=3600"), url)
        assertFalse(url.contains(SECRET))
        assertEquals("content", java.net.URI(url).toURL().readText())
        assertEquals("/my-bucket/a b/c+d.txt", requests.single().path)
    }
}
