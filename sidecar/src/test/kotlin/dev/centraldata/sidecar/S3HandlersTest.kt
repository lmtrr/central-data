package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.Headers
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.S3FolderSizeHandler
import dev.centraldata.sidecar.handlers.S3UploadHandler
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.security.MessageDigest
import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.HexFormat
import java.util.concurrent.CopyOnWriteArrayList
import java.util.zip.GZIPOutputStream

private const val SECRET = "very-secret-value"
private const val MB = 1024L * 1024L
private const val TRANSFER_ID = "delete-1"

class S3HandlersTest {
    @TempDir lateinit var dir: File

    private val mapper = ObjectMapper().registerKotlinModule()
    private val notifications = CopyOnWriteArrayList<JsonNode>()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) { _, params -> notifications.add(params) } }
    private val requests = CopyOnWriteArrayList<Request>()
    private var server: HttpServer? = null

    private data class Request(val method: String, val path: String, val query: String, val range: String?, val auth: String?,
        val sessionToken: String?, val contentType: String?, val body: String, val uri: String,
        val headers: Headers)

    @AfterEach
    fun stop() {
        server?.stop(0)
        System.clearProperty("aws.accessKeyId")
        System.clearProperty("aws.secretAccessKey")
        System.clearProperty("aws.sharedCredentialsFile")
        System.clearProperty("aws.endpointUrlS3")
    }

    private fun serve(answer: (HttpExchange) -> Unit) {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                requests += Request(exchange.requestMethod, exchange.requestURI.path, exchange.requestURI.query.orEmpty(),
                    exchange.requestHeaders.getFirst("Range"), exchange.requestHeaders.getFirst("Authorization"),
                    exchange.requestHeaders.getFirst("X-Amz-Security-Token"), exchange.requestHeaders.getFirst("Content-Type"),
                    exchange.requestBody.readBytes().decodeToString(), exchange.requestURI.toString(),
                    exchange.requestHeaders)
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
    fun `list reads a key with a character that XML cannot have`() {
        serve {
            it.reply(200, listing("""<EncodingType>url</EncodingType>
                <Contents><Key>data/bell%07+a%2Bb.txt</Key><Size>3</Size></Contents>"""))
        }
        assertEquals("bell\u0007 a+b.txt", result("s3.list", "prefix" to "data/")["objects"][0]["name"].asText())
        result("s3.folderSize", "prefix" to "data/")
        assertEquals(listOf(true, true), requests.map { "encoding-type=url" in it.query.split("&") })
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
    fun `a folder size adds up the objects of all levels and pages without the folder marker`() {
        fun content(key: String, day: Int, size: Int) =
            "<Contents><Key>$key</Key><LastModified>2024-01-0${day}T00:00:00.000Z</LastModified><Size>$size</Size></Contents>"
        serve {
            val second = it.requestURI.query.contains("continuation-token=page-2")
            it.reply(200, listing(if (second) "<IsTruncated>false</IsTruncated>" + content("data/x/c", 2, 4)
                else "<IsTruncated>true</IsTruncated><NextContinuationToken>page-2</NextContinuationToken>" +
                    content("data/", 9, 0) + content("data/a", 1, 1) + content("data/b", 3, 2)))
        }
        assertEquals(mapper.readTree("""{"objects":3,"bytes":7,"lastModified":"2024-01-03T00:00:00Z","nextToken":null}"""),
            result("s3.folderSize", "prefix" to "data/"))
        val lists = requests.map { it.query.split("&") }
        assertTrue(lists.all { query -> "prefix=data/" in query && query.none { it.startsWith("delimiter") } }, lists.toString())
    }

    @Test
    fun `a folder size of an empty folder has no time`() {
        serve { it.reply(200, listing("<IsTruncated>false</IsTruncated>")) }
        assertEquals(mapper.readTree("""{"objects":0,"bytes":0,"lastModified":null,"nextToken":null}"""),
            result("s3.folderSize", "prefix" to "data/"))
    }

    @Test
    fun `a folder size stops after 20 pages and continues from its token`() {
        serve {
            val page = Regex("continuation-token=(\\d+)").find(it.requestURI.query)?.groupValues?.get(1)?.toInt() ?: 1
            val next = if (page < 21) "<IsTruncated>true</IsTruncated><NextContinuationToken>${page + 1}</NextContinuationToken>"
                else "<IsTruncated>false</IsTruncated>"
            it.reply(200, listing("$next<Contents><Key>data/$page</Key><Size>1</Size></Contents>"))
        }
        val first = result("s3.folderSize", "prefix" to "data/")
        assertEquals(listOf("20", "21"), listOf(first["objects"].asText(), first["nextToken"].asText()))
        assertEquals(20, requests.size)
        val last = result("s3.folderSize", "prefix" to "data/", "continuationToken" to "21")
        assertEquals(1, last["objects"].asInt())
        assertTrue(last["nextToken"].isNull)
    }

    @Test
    fun `a folder size stops after its time limit but reads at least one page`() {
        dispatcher.register("s3.folderSize", S3FolderSizeHandler(mapper, Duration.ZERO))
        serve {
            it.reply(200, listing("<IsTruncated>true</IsTruncated><NextContinuationToken>${requests.size + 1}</NextContinuationToken>" +
                "<Contents><Key>data/a</Key><Size>5</Size></Contents>"))
        }
        val part = result("s3.folderSize", "prefix" to "data/")
        assertEquals(listOf("1", "5", "2"), listOf("objects", "bytes", "nextToken").map { part[it].asText() })
        assertEquals(1, requests.size)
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
    fun `the program of a profile runs once for several requests, and again after the server refuses its keys`() {
        var status = 200
        serve { it.reply(status, listing("")) }
        val runs = File(dir, "runs")
        val program = File(dir, "login.sh").apply {
            writeText("#!/bin/sh\necho run >> '$runs'\n" +
                """echo '{"Version":1,"AccessKeyId":"AKIDPROGRAM","SecretAccessKey":"x"}'""")
            setExecutable(true)
        }
        writeProfiles("[program]\ncredential_process=$program\n")
        fun list() = call("s3.list", "username" to "", "password" to "", "profile" to "program")
        repeat(3) { list() }
        assertTrue(requests.last().auth!!.contains("Credential=AKIDPROGRAM/"), requests.last().auth)
        assertEquals(1, runs.readLines().size)
        status = 403
        list()
        status = 200
        list()
        assertEquals(2, runs.readLines().size)
    }

    @Test
    fun `a profile gets its new keys after a change of the file`() {
        serve { it.reply(200, listing("")) }
        for (key in listOf("AKIDOLD", "AKIDNEW")) {
            writeProfiles("[changed]\naws_access_key_id=$key\naws_secret_access_key=x\n")
            // The SDK looks for a change of the file after one second at the earliest.
            assertTimeoutPreemptively(Duration.ofSeconds(10)) {
                do {
                    call("s3.list", "username" to "", "password" to "", "profile" to "changed")
                } while (!requests.last().auth!!.contains("Credential=$key/"))
            }
        }
    }

    @Test
    fun `a profile that cannot log in tells the reason`() {
        writeProfiles("[expired]\ncredential_process=sh -c 'echo run login >&2; exit 3'\n[half]\naws_access_key_id=A\n")
        fun message(profile: String) =
            call("s3.list", "username" to "", "password" to "", "profile" to profile)["error"]["message"].asText()
        assertEquals("The AWS profile \"expired\" has no usable credentials. " +
            "Command returned non-zero exit value (3) with error message: run login", message("expired"))
        assertEquals("The AWS profile \"half\" has no usable credentials. " +
            "Profile property 'aws_secret_access_key' was not configured for 'half'.", message("half"))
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
        assertEquals("The app cannot connect to the name minio_server:9000, because of its underscore or its form. " +
            "Use the IP address of the server.", failure("s3.list", "endpoint" to "http://minio_server:9000"))
    }

    @Test
    fun `a failure shows the AWS code and message without the secret key`() {
        serve { it.reply(403, error("InvalidAccessKeyId", "The key does not exist.")) }
        assertEquals("InvalidAccessKeyId: The key does not exist.", failure("s3.list"))
    }

    @Test
    fun `a closed SSH tunnel gives the address of the connection and not the local port`() {
        val message = failure("s3.list", "endpoint" to "https://minio.example.com:9000", "tunnelPort" to 1)
        assertEquals("Cannot connect to https://minio.example.com:9000 through the SSH tunnel", message)
    }

    @Test
    fun `a server that does not answer or does not exist gives a short message`() {
        assertTrue(failure("s3.list").matches(Regex("Cannot connect to http://127\\.0\\.0\\.1:\\d+")), failure("s3.list"))
        val unknownHost = failure("s3.list", "endpoint" to "http://s3.invalid")
        assertTrue(unknownHost.startsWith("Cannot find the host ") && unknownHost.contains("s3.invalid. Check the name and the network"), unknownHost)
        serve { Thread.sleep(3000) }
        assertEquals("S3 did not answer in 1 s", failure("s3.list", "timeoutSec" to 1))
    }

    private fun httpProxy() = "proxy" to mapOf("mode" to "http", "host" to "127.0.0.1", "port" to server!!.address.port)

    @Test
    fun `a request goes to the HTTP proxy of the connection`() {
        serve { it.reply(200, listing("<Contents><Key>a.txt</Key><Size>3</Size></Contents>")) }
        val page = result("s3.list", "endpoint" to "http://s3.invalid", httpProxy())
        assertTrue(requests.single().uri.startsWith("http://s3.invalid/my-bucket?"), requests.single().uri)
        assertEquals("a.txt", page["objects"][0]["name"].asText())
    }

    @Test
    fun `a disabled proxy sends the request directly to the server`() {
        serve { it.reply(200, listing("")) }
        result("s3.list", "proxy" to mapOf("mode" to "none", "host" to "127.0.0.1", "port" to 1))
        assertTrue(requests.single().uri.startsWith("/my-bucket?"), requests.single().uri)
    }

    @Test
    fun `the system setting uses the first HTTP proxy for the AWS host, and a failure names the proxy`() {
        val asked = CopyOnWriteArrayList<URI>()
        val previous = ProxySelector.getDefault()
        ProxySelector.setDefault(object : ProxySelector() {
            override fun select(uri: URI): List<Proxy> {
                // Java also asks for a proxy for each plain socket.
                if (uri.scheme == "socket") return listOf(Proxy.NO_PROXY)
                asked += uri
                return listOf(Proxy.NO_PROXY, Proxy(Proxy.Type.SOCKS, InetSocketAddress("127.0.0.1", 2)),
                    Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", 1)))
            }

            override fun connectFailed(uri: URI, address: SocketAddress, e: IOException) = Unit
        })
        try {
            val message = failure("s3.list", "region" to "eu-west-1", "endpoint" to "", "proxy" to mapOf("mode" to "system"))
            assertEquals("Cannot connect to the proxy 127.0.0.1:1", message)
            assertEquals(listOf(URI("https://s3.eu-west-1.amazonaws.com")), asked)
        } finally {
            ProxySelector.setDefault(previous)
        }
    }

    @Test
    fun `a proxy that does not answer is a part of the timeout message`() {
        serve { Thread.sleep(3000) }
        assertEquals("S3 did not answer in 1 s through the proxy 127.0.0.1:${server!!.address.port}",
            failure("s3.list", "endpoint" to "http://s3.invalid", "timeoutSec" to 1, httpProxy()))
    }

    private fun tunnel() = "tunnelPort" to server!!.address.port

    @Test
    fun `a tunnel gets the requests, and they keep the name of the endpoint`() {
        serve { it.reply(200, if (it.requestURI.query == null) "content" else listing("<Contents><Key>a.txt</Key><Size>3</Size></Contents>")) }
        val endpoint = "endpoint" to "http://minio.invalid:9000"
        val dest = File(dir, "a.txt")
        assertEquals("a.txt", result("s3.list", endpoint, tunnel())["objects"][0]["name"].asText())
        result("s3.download", "key" to "a.txt", "dest" to dest.path, endpoint, tunnel())
        assertEquals("content", dest.readText())
        result("s3.list", endpoint, tunnel(), "bucketInHost" to true)
        assertEquals(listOf("minio.invalid:9000", "minio.invalid:9000", "my-bucket.minio.invalid:9000"),
            requests.map { it.headers.getFirst("Host") })
        assertEquals(listOf("/my-bucket", "/my-bucket/a.txt", "/"), requests.map { it.path })
    }

    @Test
    fun `a tunnel does not use the proxy of the connection`() {
        serve { it.reply(200, listing("")) }
        val proxy = "proxy" to mapOf("mode" to "http", "host" to "127.0.0.1", "port" to 1)
        result("s3.list", "endpoint" to "http://minio.invalid:9000", tunnel(), proxy)
        assertTrue(requests.single().uri.startsWith("/my-bucket?"), requests.single().uri)
    }

    @Test
    fun `a temporary link has the real endpoint and not the tunnel`() {
        val url = result("s3.link", "key" to "a.txt", "endpoint" to "http://minio.invalid:9000", "tunnelPort" to 1)["url"].asText()
        assertTrue(url.startsWith("http://minio.invalid:9000/my-bucket/a.txt?"), url)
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

    private fun gzip(text: String): ByteArray =
        ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { it.write(text.toByteArray()) } }.toByteArray()

    @Test
    fun `read gives the decompressed text of a gzip object`() {
        serve { it.reply(206, gzip("hello")) }
        val chunk = result("s3.read", "key" to "a.txt.gz", "gzip" to true, "length" to MB)
        assertEquals("bytes=0-${MB - 1}", requests.single().range)
        assertEquals(mapper.readTree("""{"offset":0,"bytes":5,"binary":false,"text":"hello","truncated":false}"""), chunk)
    }

    @Test
    fun `read decompresses a gzip object that has no gzip name`() {
        serve { it.reply(206, gzip("hello")) }
        val chunk = result("s3.read", "key" to "a.txt")
        assertEquals(mapper.readTree("""{"offset":0,"bytes":5,"binary":false,"text":"hello","truncated":false}"""), chunk)
    }

    @Test
    fun `a gzip read accepts only offset 0`() {
        val response = call("s3.read", "key" to "a.txt.gz", "gzip" to true, "offset" to 1)
        assertEquals(RpcErrorCodes.INVALID_PARAMS, response.at("/error/code").asInt())
    }

    @Test
    fun `preview reads the rows of a compressed CSV file`() {
        val content = gzip("id,name\n1,a\n")
        serve { if (it.requestMethod == "HEAD") it.replySize(content.size.toLong()) else it.reply(200, content) }
        assertEquals("""[["1","a"]]""", result("s3.preview", "key" to "dir/t.csv.gz").get("rows").toString())
    }

    @Test
    fun `preview reads the rows of a compressed JSON file`() {
        val content = gzip("{\"id\":1}\n{\"id\":2}\n")
        serve { if (it.requestMethod == "HEAD") it.replySize(content.size.toLong()) else it.reply(200, content) }
        assertEquals("[[1],[2]]", result("s3.preview", "key" to "dir/t.json.gz").get("rows").toString())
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
    fun `preview reads only the start of a CSV object that is larger than 64 MB`() {
        val block = "id,name\n".plus("1,a\n".repeat(MB.toInt())).toByteArray().copyOf(MB.toInt())
        serve { if (it.requestMethod == "HEAD") it.replySize(64 * MB + 1) else it.reply(206, block) }
        assertEquals("""[["1","a"],["1","a"]]""", result("s3.preview", "key" to "t.csv", "limit" to 2)["rows"].toString())
        assertEquals(listOf(null, "bytes=0-${MB - 1}"), requests.map { it.range })
    }

    @Test
    fun `a preview does not mix two versions of an object`() {
        serve {
            it.responseHeaders.add("ETag", "\"v1\"")
            when {
                it.requestMethod == "HEAD" -> it.replySize(64 * MB + 1)
                it.requestHeaders.getFirst("If-Match") == "\"v1\"" -> it.reply(412, error("PreconditionFailed", "It changed."))
                else -> it.reply(206, "id\n1\n".repeat(MB.toInt()).toByteArray().copyOf(MB.toInt()))
            }
        }
        assertEquals("The file changed during the preview. Try again.", failure("s3.preview", "key" to "t.csv"))
    }

    @Test
    fun `a failed range read of a preview shows the AWS code and message`() {
        serve {
            if (it.requestMethod == "HEAD") it.replySize(64 * MB + 1)
            else it.reply(403, error("AccessDenied", "No read access."))
        }
        assertEquals("AccessDenied: No read access.", failure("s3.preview", "key" to "t.csv"))
    }

    // Seen with Garage, which has "garage" as its region.
    @Test
    fun `an answer about a wrong region tells to check the region`() {
        serve { it.reply(400, error("AuthorizationHeaderMalformed", "Unexpected scope: 20261226/us-east-1/s3/aws4_request")) }
        assertEquals("AuthorizationHeaderMalformed: Unexpected scope: 20261226/us-east-1/s3/aws4_request. " +
            "Check the region of the connection.", failure("s3.list"))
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

    @Test
    fun `a temporary link tells when the temporary keys of the login end before it`() {
        fun keysEnd(profile: String, end: Instant): String? {
            val keys = """{"Version":1,"AccessKeyId":"A","SecretAccessKey":"x","SessionToken":"t","Expiration":"$end"}"""
            writeProfiles("[$profile]\ncredential_process=echo '$keys'\n")
            val login = arrayOf("username" to "", "password" to "", "profile" to profile)
            return result("s3.link", "key" to "a.txt", "endpoint" to "https://s3.invalid", *login)["keysEnd"]?.asText()
        }
        val now = Instant.now().truncatedTo(ChronoUnit.SECONDS)
        assertEquals("${now.plusSeconds(1800)}", keysEnd("short", now.plusSeconds(1800)))
        assertEquals(null, keysEnd("long", now.plusSeconds(7200)))
    }

    private fun source(text: String) = File(dir, "a.csv").apply { writeText(text) }.path

    private fun operations() = requests.map { "${it.method} ${it.query}".trim() }

    @Test
    fun `an upload sends the content and the content type of the file`() {
        serve { it.reply(if (it.requestMethod == "HEAD") 404 else 200, "") }
        assertEquals(4L, result("s3.upload", "key" to "data/a.csv", "source" to source("id,1"))["bytes"].asLong())
        val put = requests.last()
        assertEquals(listOf("PUT", "/my-bucket/data/a.csv", "text/csv", "id,1"), listOf(put.method, put.path, put.contentType, put.body))
    }

    @Test
    fun `an upload replaces an existing key only with overwrite`() {
        serve { it.reply(200, "") }
        val params = arrayOf<Pair<String, Any>>("key" to "a.csv", "source" to source("new"))
        assertEquals("a.csv already exists.", failure("s3.upload", *params))
        assertEquals(listOf("HEAD"), operations())
        result("s3.upload", *params, "overwrite" to true)
        assertEquals(listOf("HEAD", "PUT"), operations())
    }

    // The real limits need a file of more than 64 MB.
    private fun useSmallParts() =
        dispatcher.register("s3.upload", S3UploadHandler(mapper, multipartThreshold = 4, minPartBytes = 4))

    private fun HttpExchange.startMultipart() =
        reply(200, "<InitiateMultipartUploadResult><UploadId>up-1</UploadId></InitiateMultipartUploadResult>")

    @Test
    fun `a large file goes up in ordered parts`() {
        useSmallParts()
        serve {
            val query = it.requestURI.query
            if (query == "uploads") return@serve it.startMultipart()
            if (it.requestMethod == "POST") return@serve it.reply(200, "<CompleteMultipartUploadResult/>")
            it.responseHeaders.add("ETag", "etag-${query.substringAfter("partNumber=").substringBefore("&")}")
            it.reply(200, "")
        }
        result("s3.upload", "key" to "a.csv", "source" to source("0123456789"), "overwrite" to true)
        assertEquals("text/csv", requests.first().contentType)
        val parts = requests.filter { it.method == "PUT" }
        assertEquals(listOf("0123", "4567", "89"), parts.map { it.body })
        assertEquals(listOf(1, 2, 3).map { setOf("partNumber=$it", "uploadId=up-1") }, parts.map { it.query.split("&").toSet() })
        val complete = requests.last()
        assertEquals("POST uploadId=up-1", "${complete.method} ${complete.query}")
        val completed = Regex("<ETag>(.*?)</ETag><PartNumber>(.*?)</PartNumber>|<PartNumber>(.*?)</PartNumber><ETag>(.*?)</ETag>")
            .findAll(complete.body).map { match -> match.groupValues.drop(1).filter { it.isNotEmpty() }.toSet() }.toList()
        assertEquals(listOf(1, 2, 3).map { setOf("etag-$it", "$it") }, completed)
    }

    @Test
    fun `an object that appears during a large upload stays`() {
        useSmallParts()
        serve {
            when {
                it.requestMethod == "HEAD" -> it.reply(if (requests.size == 1) 404 else 200, "")
                it.requestURI.query == "uploads" -> it.startMultipart()
                else -> it.reply(200, "")
            }
        }
        assertEquals("a.csv already exists.", failure("s3.upload", "key" to "a.csv", "source" to source("01234")))
        assertEquals("DELETE uploadId=up-1", operations().last())
        assertFalse("POST uploadId=up-1" in operations())
    }

    @Test
    fun `AWS itself refuses to replace an object that appears after the check`() {
        serve {
            val refused = it.requestHeaders.getFirst("If-None-Match") == "*"
            when {
                it.requestMethod == "HEAD" -> it.reply(404, "")
                it.requestURI.query == "uploads" -> it.startMultipart()
                refused -> it.reply(412, error("PreconditionFailed", "The condition did not hold."))
                else -> it.reply(200, "")
            }
        }
        System.setProperty("aws.endpointUrlS3", "http://127.0.0.1:${server!!.address.port}")
        useSmallParts()
        for (content in listOf("0123", "01234")) {
            assertEquals("a.csv already exists.",
                failure("s3.upload", "endpoint" to "", "key" to "a.csv", "source" to source(content)))
        }
    }

    private fun md5(bytes: ByteArray): ByteArray = MessageDigest.getInstance("MD5").digest(bytes)

    private fun hex(bytes: ByteArray): String = HexFormat.of().formatHex(bytes)

    /**
     * AWS saves the object, but its answer is lost, so the SDK gets 412 for the second request.
     * [stored] gives the answer to the request for the properties of this object.
     */
    private fun uploadWithLostAnswer(content: String, stored: (HttpExchange) -> Unit): JsonNode {
        server?.stop(0)
        requests.clear()
        var saves = 0
        serve {
            val query = it.requestURI.query.orEmpty()
            when {
                it.requestMethod == "HEAD" -> if (saves == 0) it.reply(404, "") else stored(it)
                query == "uploads" -> it.startMultipart()
                "partNumber" in query -> {
                    it.responseHeaders.add("ETag", "\"${hex(md5(requests.last().body.toByteArray()))}\"")
                    it.reply(200, "")
                }
                it.requestMethod == "DELETE" -> it.reply(204, "")
                saves++ == 0 -> it.reply(500, error("InternalError", "The answer is lost."))
                else -> it.reply(412, error("PreconditionFailed", "The condition did not hold."))
            }
        }
        System.setProperty("aws.endpointUrlS3", "http://127.0.0.1:${server!!.address.port}")
        useSmallParts()
        return call("s3.upload", "endpoint" to "", "key" to "a.csv", "source" to source(content))
    }

    private fun HttpExchange.replyObject(size: Long, etag: String, encryption: String? = null) {
        responseHeaders.add("ETag", "\"$etag\"")
        encryption?.let { responseHeaders.add("x-amz-server-side-encryption", it) }
        replySize(size)
    }

    private val partsETag = hex(md5(md5("0123".toByteArray()) + md5("4".toByteArray()))) + "-2"

    @Test
    fun `an upload is complete when AWS has its content after a lost answer`() {
        for ((content, etag) in listOf("0123" to hex(md5("0123".toByteArray())), "01234" to partsETag)) {
            val response = uploadWithLostAnswer(content) { it.replyObject(content.length.toLong(), etag) }
            assertEquals(content.length, response.at("/result/bytes").asInt(), response.toString())
            assertTrue(requests.none { it.method == "DELETE" })
        }
    }

    @Test
    fun `an upload with a conflict tells that it cannot know the origin of the object only when this is true`() {
        val doubt = "a.csv already exists. The app cannot read it, so it is possible that it comes from this upload."
        val other = hex(md5("other".toByteArray()))
        val answers = listOf<Pair<String, (HttpExchange) -> Unit>>(
            doubt to { it.reply(403, "") },
            doubt to { it.replyObject(5, other, "aws:kms") },
            "a.csv already exists." to { it.replyObject(5, other, "AES256") },
            "a.csv already exists." to { it.replyObject(6, other, "aws:kms") },
        )
        for ((message, stored) in answers) {
            assertEquals(message, uploadWithLostAnswer("01234", stored).at("/error/message").asText())
            assertEquals("DELETE uploadId=up-1", operations().last())
        }
    }

    @Test
    fun `a failed part aborts the upload and gives the first error`() {
        useSmallParts()
        serve {
            when {
                it.requestURI.query == "uploads" -> it.startMultipart()
                it.requestMethod == "DELETE" -> it.reply(403, error("AccessDenied", "No abort."))
                it.requestURI.query.contains("partNumber=2") -> it.reply(400, error("BadDigest", "The part is damaged."))
                else -> it.reply(200, "")
            }
        }
        assertEquals("BadDigest: The part is damaged.",
            failure("s3.upload", "key" to "a.csv", "source" to source("0123456789"), "overwrite" to true))
        assertEquals("DELETE uploadId=up-1", operations().last())
        assertEquals(2, requests.count { it.method == "PUT" })
    }

    @Test
    fun `a new folder is an empty object with a slash at the end`() {
        serve { it.reply(if (it.requestMethod == "HEAD") 404 else 200, "") }
        result("s3.mkdir", "key" to "data/new/")
        val put = requests.last()
        assertEquals(listOf("PUT", "/my-bucket/data/new/", ""), listOf(put.method, put.path, put.body))
        assertEquals(RpcErrorCodes.INVALID_PARAMS, call("s3.mkdir", "key" to "data/new")["error"]["code"].asInt())
    }

    @Test
    fun `a new folder does not replace an existing one`() {
        serve { it.reply(200, "") }
        assertEquals("data/ already exists.", failure("s3.mkdir", "key" to "data/"))
        assertEquals(listOf("HEAD"), operations())
    }

    // AWS answers 403 to a HEAD of a missing object when a policy lets the user list only one folder.
    @Test
    fun `a user who can list only one folder makes new objects and does not replace existing ones`() {
        var stored = ""
        serve {
            when (it.requestMethod) {
                "HEAD" -> it.sendResponseHeaders(403, -1)
                "GET" -> it.reply(200, listing(stored))
                else -> it.reply(200, "")
            }
        }

        val folder = "key" to "home/ann/new/"
        result("s3.mkdir", folder)
        assertEquals(listOf("HEAD", "GET", "PUT"), requests.map { it.method })
        assertTrue("prefix=home/ann/new/" in requests[1].query, requests[1].query)

        stored = "<Contents><Key>home/ann/new/a.csv</Key></Contents>"
        result("s3.mkdir", folder)

        stored = "<Contents><Key>home/ann/new/</Key></Contents>"
        assertEquals("home/ann/new/ already exists.", failure("s3.mkdir", folder))
    }

    @Test
    fun `delete removes one object and refuses an empty key`() {
        serve { it.reply(204, "") }
        result("s3.delete", "key" to "data/a.csv")
        assertEquals(RpcErrorCodes.INVALID_PARAMS, call("s3.delete", "key" to "")["error"]["code"].asInt())
        assertEquals("DELETE /my-bucket/data/a.csv", requests.single().let { "${it.method} ${it.path}" })
    }

    private fun serveTwoPages(lastPage: String = "<Contents><Key>data/c</Key></Contents>", deleteReply: (String) -> String) = serve {
        if (it.requestMethod == "POST") return@serve it.reply(200, "<DeleteResult>${deleteReply(requests.last().body)}</DeleteResult>")
        val second = it.requestURI.query.contains("continuation-token=page-2")
        it.reply(200, listing(if (second) "<IsTruncated>false</IsTruncated>$lastPage"
            else "<IsTruncated>true</IsTruncated><NextContinuationToken>page-2</NextContinuationToken>" +
                "<Contents><Key>data/a</Key></Contents><Contents><Key>data/x/b</Key></Contents>"))
    }

    @Test
    fun `a folder delete follows all pages and counts the objects`() {
        serveTwoPages { "" }
        assertEquals(3L, result("s3.deleteFolder", "prefix" to "data/")["deleted"].asLong())
        val lists = requests.filter { it.method == "GET" }.map { it.query.split("&") }
        assertTrue(lists.all { query -> "prefix=data/" in query && query.none { it.startsWith("delimiter") } }, lists.toString())
        val keys = requests.filter { it.method == "POST" }
            .map { request -> Regex("<Key>(.*?)</Key>").findAll(request.body).map { it.groupValues[1] }.toList() }
        assertEquals(listOf(listOf("data/a", "data/x/b"), listOf("data/c")), keys)
    }

    @Test
    fun `a folder delete removes a key with a character that XML cannot have`() {
        serve { exchange ->
            when (exchange.requestMethod) {
                "GET" -> exchange.reply(200, listing("""<EncodingType>url</EncodingType>
                    <Contents><Key>data/bell%07</Key></Contents><Contents><Key>data/b</Key></Contents>"""))
                "POST" -> exchange.reply(200, "<DeleteResult></DeleteResult>")
                else -> exchange.reply(204, "")
            }
        }
        assertEquals(2L, result("s3.deleteFolder", "prefix" to "data/")["deleted"].asLong())
        assertEquals(listOf("/my-bucket/data/bell\u0007"), requests.filter { it.method == "DELETE" }.map { it.path })
        val bulk = requests.single { it.method == "POST" }.body
        assertTrue("<Key>data/b</Key>" in bulk && "bell" !in bulk, bulk)
    }

    @Test
    fun `a folder delete and a folder size refuse a prefix that is empty or has no slash`() {
        serve { it.reply(200, "") }
        for (method in listOf("s3.deleteFolder", "s3.folderSize")) {
            for (prefix in listOf("", "data")) {
                assertEquals(RpcErrorCodes.INVALID_PARAMS, call(method, "prefix" to prefix)["error"]["code"].asInt())
            }
        }
        assertTrue(requests.isEmpty())
    }

    @Test
    fun `a folder delete with an error names the key and the number of deleted objects`() {
        serveTwoPages { body ->
            if (body.contains("data/c")) "<Error><Key>data/c</Key><Code>AccessDenied</Code><Message>Locked.</Message></Error>" else ""
        }
        assertEquals("The delete stopped after 2 objects. data/c: AccessDenied: Locked.",
            failure("s3.deleteFolder", "prefix" to "data/"))
    }

    private fun stopDelete() = assertTrue(result("transfer.cancel", "id" to TRANSFER_ID)["stopped"].asBoolean())

    private val stoppableDelete = arrayOf<Pair<String, Any>>("prefix" to "data/", "transferId" to TRANSFER_ID)

    @Test
    fun `a stopped folder delete keeps the remaining objects and gives the number of deleted objects`() {
        serveTwoPages { stopDelete(); "" }
        val error = call("s3.deleteFolder", *stoppableDelete)["error"]
        assertEquals(RpcErrorCodes.TRANSFER_STOPPED, error["code"].asInt())
        assertEquals("The app deleted 2 objects before the stop.", error["message"].asText())
        assertTrue(requests.none { it.method == "POST" && "data/c" in it.body })
        assertEquals(listOf("""{"id":"$TRANSFER_ID","done":2,"total":null}"""), notifications.map { it.toString() })
    }

    @Test
    fun `a stop after the last object does not fail the folder delete`() {
        serveTwoPages { body -> if ("data/c" in body) stopDelete(); "" }
        assertEquals(3L, result("s3.deleteFolder", *stoppableDelete)["deleted"].asLong())
        server?.stop(0)
        serveTwoPages(lastPage = "") { stopDelete(); "" }
        assertEquals(2L, result("s3.deleteFolder", *stoppableDelete)["deleted"].asLong())
    }

    @Test
    fun `a failure of a folder delete after a stop keeps its message`() {
        serveTwoPages {
            stopDelete()
            "<Error><Key>data/a</Key><Code>AccessDenied</Code><Message>Locked.</Message></Error>"
        }
        assertEquals("The delete stopped after 1 objects. data/a: AccessDenied: Locked.", failure("s3.deleteFolder", *stoppableDelete))
    }

    private fun serveRename(copyStatus: Int = 200, deleteStatus: Int = 204, copyHeaders: MutableMap<String, String?> = mutableMapOf()) = serve {
        val isSource = it.requestURI.path.endsWith("/old é.csv")
        when (it.requestMethod) {
            "HEAD" -> {
                it.responseHeaders.add("ETag", "\"tag\"")
                it.responseHeaders.add("x-amz-storage-class", "STANDARD_IA")
                it.reply(if (isSource) 200 else 404, "")
            }
            "PUT" -> {
                for (name in listOf("source", "source-if-match")) copyHeaders[name] = it.requestHeaders.getFirst("x-amz-copy-$name")
                copyHeaders["class"] = it.requestHeaders.getFirst("x-amz-storage-class")
                it.reply(copyStatus, if (copyStatus == 200) "<CopyObjectResult/>" else error("AccessDenied", "No copy."))
            }
            else -> it.reply(deleteStatus, if (deleteStatus == 204) "" else error("AccessDenied", "Locked."))
        }
    }

    private val rename = arrayOf<Pair<String, Any>>("key" to "data/old é.csv", "destination" to "data/new.csv")

    @Test
    fun `a rename copies the object with its storage class and then deletes the old one`() {
        val headers = mutableMapOf<String, String?>()
        serveRename(copyHeaders = headers)
        result("s3.rename", *rename)
        assertEquals(listOf("HEAD new.csv", "HEAD old é.csv", "PUT new.csv", "HEAD old é.csv", "DELETE old é.csv"),
            requests.map { "${it.method} ${it.path.substringAfterLast('/')}" })
        assertEquals(mapOf("source" to "my-bucket/data/old%20%C3%A9.csv", "source-if-match" to "\"tag\"", "class" to "STANDARD_IA"), headers)
    }

    @Test
    fun `a rename keeps the old object when the copy fails`() {
        serveRename(copyStatus = 403)
        assertEquals("AccessDenied: No copy.", failure("s3.rename", *rename))
        assertTrue(requests.none { it.method == "DELETE" })
    }

    @Test
    fun `a rename tells that the old object stays when its delete fails`() {
        serveRename(deleteStatus = 403)
        assertEquals("The copy data/new.csv is complete, but the old object data/old é.csv stays. Locked.", failure("s3.rename", *rename))
    }

    /** The endpoint in the parameters means a server that is not AWS. */
    private fun awsAndOtherServer(): List<Array<Pair<String, Any>>> {
        System.setProperty("aws.endpointUrlS3", "http://127.0.0.1:${server!!.address.port}")
        return listOf(arrayOf(*rename, "endpoint" to ""), rename)
    }

    private fun HttpExchange.isOldObject() = requestURI.path.endsWith("/old é.csv")

    @Test
    fun `a rename keeps an old object that changes after the copy`() {
        var version = "\"v1\""
        var deleted = false
        serve {
            it.responseHeaders.add("ETag", version)
            when (it.requestMethod) {
                "HEAD" -> it.reply(if (it.isOldObject()) 200 else 404, "")
                "PUT" -> { version = "\"v2\""; it.reply(200, "<CopyObjectResult/>") }
                else -> {
                    val condition = it.requestHeaders.getFirst("If-Match") ?: version
                    if (condition == version) deleted = true
                    it.reply(if (condition == version) 204 else 412, "")
                }
            }
        }
        for (params in awsAndOtherServer()) {
            version = "\"v1\""
            assertEquals("The copy data/new.csv is complete, but the old object data/old é.csv changed in that time and stays.",
                failure("s3.rename", *params))
            assertFalse(deleted)
        }
    }

    @Test
    fun `a rename is complete when a different program deletes the old object`() {
        var copied = false
        serve {
            when (it.requestMethod) {
                "HEAD" -> it.reply(if (it.isOldObject() && !copied) 200 else 404, "")
                "PUT" -> { copied = true; it.reply(200, "<CopyObjectResult/>") }
                else -> it.reply(404, error("NoSuchKey", "The key does not exist."))
            }
        }
        for (params in awsAndOtherServer()) {
            copied = false
            result("s3.rename", *params)
        }
    }

    @Test
    fun `AWS itself refuses to rename to an object that appears after the check`() {
        serve {
            val isRefused = it.requestHeaders.getFirst("If-None-Match") == "*"
            when (it.requestMethod) {
                "HEAD" -> it.reply(if (it.isOldObject() || requests.any { request -> request.method == "PUT" }) 200 else 404, "")
                "PUT" -> it.reply(if (isRefused) 412 else 200, if (isRefused) "" else "<CopyObjectResult/>")
                else -> it.reply(204, "")
            }
        }
        assertEquals("data/new.csv already exists.", failure("s3.rename", *awsAndOtherServer().first()))
        val signedHeaders = requests.single { it.method == "PUT" }.auth!!.substringAfter("SignedHeaders=").substringBefore(",")
        assertTrue("if-none-match" in signedHeaders.split(";"), signedHeaders)
        assertTrue(requests.none { it.method == "DELETE" })
    }

    @Test
    fun `a rename with a copy that can be its own keeps the old object`() {
        var copies = 0
        serve {
            when {
                it.requestMethod == "HEAD" && (it.isOldObject() || copies > 0) -> it.replyObject(3, "same")
                it.requestMethod == "HEAD" -> it.reply(404, "")
                it.requestMethod == "PUT" && copies++ == 0 -> it.reply(500, error("InternalError", "The answer is lost."))
                it.requestMethod == "PUT" -> it.reply(412, error("PreconditionFailed", "The condition did not hold."))
                else -> it.reply(204, "")
            }
        }
        assertEquals("data/new.csv already exists. It is possible that it comes from this rename. " +
            "The old object data/old é.csv is unchanged.", failure("s3.rename", *awsAndOtherServer().first()))
        assertTrue(requests.none { it.method == "DELETE" })
    }

    @Test
    fun `a rename does not name the destination as the reason when only the old object changes`() {
        serve {
            if (it.requestMethod == "HEAD") it.reply(if (it.isOldObject()) 200 else 404, "")
            else it.reply(412, error("PreconditionFailed", "The condition did not hold."))
        }
        for (params in awsAndOtherServer()) {
            assertEquals("A different program changed data/old é.csv or data/new.csv during the rename. " +
                "The old object stays. Try again.", failure("s3.rename", *params))
        }
        assertTrue(requests.none { it.method == "DELETE" })
    }

    @Test
    fun `only AWS gets a condition for the new object of a rename`() {
        serveRename()
        awsAndOtherServer().forEach { result("s3.rename", *it) }
        assertEquals(listOf("*", null), requests.filter { it.method == "PUT" }.map { it.headers.getFirst("If-None-Match") })
    }

    @Test
    fun `a rename does not replace an existing object`() {
        serve { it.reply(200, "") }
        assertEquals("data/new.csv already exists.", failure("s3.rename", *rename))
        assertEquals(listOf("HEAD"), operations())
    }
}
