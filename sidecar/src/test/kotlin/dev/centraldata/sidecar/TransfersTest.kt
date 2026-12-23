package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.HdfsDownloadHandler
import dev.centraldata.sidecar.handlers.HdfsUploadHandler
import dev.centraldata.sidecar.handlers.S3UploadHandler
import dev.centraldata.sidecar.handlers.SftpPool
import dev.centraldata.sidecar.handlers.Transfers
import dev.centraldata.sidecar.handlers.registerS3
import dev.centraldata.sidecar.handlers.registerSftp
import dev.centraldata.sidecar.handlers.registerTransfers
import java.io.File
import java.net.InetSocketAddress
import java.time.Duration
import java.util.concurrent.Callable
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

private const val HOST = "test-host"
private const val ID = "transfer-1"
private const val STOPPED = "The transfer was stopped."
private const val PART_BYTES = 8 * 1024 * 1024
private const val FILE_BYTES = 2 * PART_BYTES

// Less than the socket timeout of the AWS SDK, which is 30 s. Thus the stop itself must end a request without an answer.
private const val WAIT_SECONDS = 20L

class TransfersTest {
    @TempDir lateinit var dir: File
    private val mapper = ObjectMapper().registerKotlinModule()
    private val pool = Executors.newCachedThreadPool()
    private val processes = CopyOnWriteArrayList<Process>()
    private val notifications = CopyOnWriteArrayList<JsonNode>()
    private val requests = CopyOnWriteArrayList<String>()
    private val testEnd = CountDownLatch(1)
    private val content = ByteArray(FILE_BYTES) { it.toByte() }
    private val sftpPool = SftpPool { startSftpServer() }
    private val dispatcher = dispatcher(Duration.ZERO)
    @Volatile private var onProgress: () -> Unit = {}
    private var server: HttpServer? = null

    private class Outcome(val response: JsonNode, val isInterrupted: Boolean)

    @AfterEach
    fun stop() {
        testEnd.countDown()
        server?.stop(0)
        processes.forEach { it.destroyForcibly() }
        pool.shutdownNow()
    }

    private fun dispatcher(interval: Duration): Dispatcher {
        val transfers = Transfers(mapper, { method, params ->
            assertEquals("transfer.progress", method)
            notifications.add(params)
            onProgress()
        }, interval)
        return Dispatcher(mapper).also {
            registerTransfers(it, mapper, transfers)
            registerS3(it, mapper, transfers)
            registerSftp(it, mapper, transfers, sftpPool)
            it.register("s3.upload", S3UploadHandler(mapper, transfers, PART_BYTES.toLong(), PART_BYTES.toLong()))
            it.register("hdfs.download", HdfsDownloadHandler(mapper, transfers))
            it.register("hdfs.upload", HdfsUploadHandler(mapper, transfers))
        }
    }

    private fun startSftpServer(): Process {
        val program = SERVER_PROGRAMS.firstOrNull { File(it).canExecute() } ?: error("sftp-server is not installed")
        return ProcessBuilder(program).start().also { processes += it }
    }

    private fun Dispatcher.call(method: String, params: Map<String, Any>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(
            dispatch(mapper.writeValueAsString(mapOf("id" to 1, "method" to method, "params" to params)))))

    private fun start(method: String, params: Map<String, Any>): Future<Outcome> = pool.submit(Callable {
        val response = dispatcher.call(method, params + ("transferId" to ID))
        Outcome(response, Thread.currentThread().isInterrupted)
    })

    private fun cancel(id: String = ID): JsonNode = dispatcher.call("transfer.cancel", mapOf("id" to id)).at("/result/stopped")

    private fun CountDownLatch.waitFor() = assertTrue(await(WAIT_SECONDS, TimeUnit.SECONDS))

    /** Stops the transfer after [ready], and gives the message of its error. */
    private fun stopAfter(ready: CountDownLatch, transfer: Future<Outcome>): String {
        ready.waitFor()
        assertTrue(cancel().asBoolean())
        return stoppedMessage(transfer)
    }

    private fun stoppedMessage(transfer: Future<Outcome>): String {
        val outcome = transfer.get(WAIT_SECONDS, TimeUnit.SECONDS)
        assertEquals(-32011, outcome.response.at("/error/code").asInt(), outcome.response.toString())
        assertFalse(outcome.isInterrupted)
        assertFalse(cancel().asBoolean())
        return outcome.response.at("/error/message").asText()
    }

    private fun serve(answer: (HttpExchange) -> Unit): String {
        server?.stop(0)
        val started = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        started.executor = pool
        started.createContext("/") { exchange ->
            requests += "${exchange.requestMethod} ${exchange.requestURI.path} ${exchange.requestURI.query.orEmpty()}".trim()
            exchange.use(answer)
        }
        started.start()
        server = started
        return "http://127.0.0.1:${started.address.port}"
    }

    private fun HttpExchange.reply(status: Int, body: ByteArray = ByteArray(0)) {
        sendResponseHeaders(status, if (body.isEmpty()) -1 else body.size.toLong())
        if (body.isNotEmpty()) responseBody.write(body)
    }

    private fun HttpExchange.reply(body: String) = reply(200, body.toByteArray())

    private fun HttpExchange.dataLocation() = reply("""{"Location":"http://127.0.0.1:${localAddress.port}/data"}""")

    /** Sends the first half of the file, and then nothing. */
    private fun HttpExchange.sendHalf() {
        sendResponseHeaders(200, content.size.toLong())
        responseBody.write(content, 0, content.size / 2)
        responseBody.flush()
        testEnd.await()
    }

    private fun HttpExchange.startMultipart() =
        reply("<InitiateMultipartUploadResult><UploadId>up-1</UploadId></InitiateMultipartUploadResult>")

    private fun hdfs(base: String) = mapOf("baseUrl" to base, "path" to "/remote")

    private fun s3(base: String) = mapOf("endpoint" to base, "bucket" to "b", "region" to "us-east-1", "key" to "remote",
        "username" to "AKIDTEST", "password" to "secret")

    private fun sftp(path: File) = mapOf("sshHost" to HOST, "path" to path.path)

    private fun source() = File(dir, "source").apply { writeBytes(content) }

    private fun assertProgress(method: String, params: Map<String, Any>) {
        notifications.clear()
        val response = dispatcher.call(method, params + ("transferId" to ID))
        assertEquals(FILE_BYTES, response.at("/result/bytes").asInt(), "$method $response")
        val done = notifications.map { it["done"].asLong() }
        assertEquals(done.distinct().sorted(), done, method)
        assertEquals(FILE_BYTES.toLong(), done.last(), method)
        assertEquals(setOf(ID to FILE_BYTES), notifications.map { it["id"].asText() to it["total"].asInt() }.toSet(), method)
        dispatcher.call(method, params)
        assertEquals(done.size, notifications.size, "$method: a notification after the response or without an id")
    }

    @Test
    fun `the progress of an HDFS transfer goes up to the total`() {
        val uploads = CopyOnWriteArrayList<Triple<String?, String?, ByteArray>>()
        val base = serve {
            when {
                it.requestURI.query.orEmpty().contains("GETFILESTATUS") -> it.reply(404)
                it.requestURI.path != "/data" -> it.dataLocation()
                it.requestMethod == "GET" -> it.reply(200, content)
                else -> {
                    uploads += Triple(it.requestHeaders.getFirst("Content-Length"),
                        it.requestHeaders.getFirst("Transfer-Encoding"), it.requestBody.readBytes())
                    it.reply(201)
                }
            }
        }
        val dest = File(dir, "dest")
        assertProgress("hdfs.download", hdfs(base) + ("dest" to dest.path))
        assertArrayEquals(content, dest.readBytes())
        assertProgress("hdfs.upload", hdfs(base) + ("source" to source().path))
        assertEquals(2, uploads.size)
        for ((length, encoding, body) in uploads) {
            assertEquals("$FILE_BYTES" to null, length to encoding)
            assertArrayEquals(content, body)
        }
    }

    @Test
    fun `the progress of an S3 transfer goes up to the total`() {
        val base = serve {
            it.requestBody.readBytes()
            it.responseHeaders.add("ETag", "tag")
            when {
                it.requestMethod == "GET" -> it.reply(200, content)
                it.requestURI.query == "uploads" -> it.startMultipart()
                it.requestMethod == "POST" -> it.reply("<CompleteMultipartUploadResult/>")
                else -> it.reply(200)
            }
        }
        val dest = File(dir, "dest")
        assertProgress("s3.download", s3(base) + ("dest" to dest.path))
        assertArrayEquals(content, dest.readBytes())
        assertProgress("s3.upload", s3(base) + mapOf("source" to source().path, "overwrite" to true))
    }

    @Test
    fun `the progress of an SFTP transfer goes up to the total`() {
        val copy = File(dir, "copy")
        assertProgress("sftp.upload", sftp(copy) + mapOf("source" to source().path, "overwrite" to true))
        assertArrayEquals(content, copy.readBytes())
        assertProgress("sftp.download", sftp(copy) + ("dest" to File(dir, "dest").path))
    }

    @Test
    fun `only one notification goes out in one interval`() {
        val params = sftp(source()) + mapOf("dest" to File(dir, "dest").path, "transferId" to ID)
        dispatcher(Duration.ofHours(1)).call("sftp.download", params)
        assertEquals(1, notifications.size)
    }

    @Test
    fun `a retry does not make the progress smaller`() {
        val base = serve { if (requests.size == 1) sendCutFile(it) else it.reply(200, content) }
        assertProgress("s3.download", s3(base) + ("dest" to File(dir, "dest").path))
        assertEquals(3, requests.size)
    }

    private fun sendCutFile(exchange: HttpExchange) {
        exchange.sendResponseHeaders(200, content.size.toLong())
        exchange.responseBody.write(content, 0, content.size / 2)
        exchange.responseBody.flush()
        // The end of the exchange closes the connection before the end of the file.
    }

    @Test
    fun `a stopped download from a silent HTTP server keeps the old file`() {
        val base = serve { if (it.requestURI.path.startsWith("/webhdfs")) it.dataLocation() else it.sendHalf() }
        val dest = File(dir, "dest").apply { writeText("old") }
        for ((method, params) in listOf("hdfs.download" to hdfs(base), "s3.download" to s3(base))) {
            val ready = CountDownLatch(1)
            onProgress = ready::countDown
            assertEquals(STOPPED, stopAfter(ready, start(method, params + ("dest" to dest.path))), method)
            assertEquals("old", dest.readText())
            assertEquals(listOf("dest"), dir.list()?.toList())
        }
    }

    /** An HDFS with one path. An upload changes the file only when [creates] is true, and then waits. */
    private inner class FakeHdfs(private var file: String?, private val creates: Boolean) {
        val uploadStarted = CountDownLatch(1)

        fun answer(exchange: HttpExchange) {
            val query = exchange.requestURI.query.orEmpty()
            when {
                exchange.requestURI.path == "/data" -> startUpload()
                exchange.requestMethod == "DELETE" -> exchange.reply("""{"boolean":true}""")
                query.contains("GETFILESTATUS") -> file?.let { exchange.reply("""{"FileStatus":$it}""") } ?: exchange.reply(404)
                else -> exchange.dataLocation()
            }
        }

        private fun startUpload() {
            if (creates) file = """{"type":"FILE","fileId":2,"length":0,"modificationTime":2}"""
            uploadStarted.countDown()
            testEnd.await()
        }
    }

    private fun stopHdfsUpload(old: String?, creates: Boolean, overwrite: Boolean): String {
        requests.clear()
        val hdfs = FakeHdfs(old, creates)
        val base = serve(hdfs::answer)
        val upload = start("hdfs.upload", hdfs(base) + mapOf("source" to source().path, "overwrite" to overwrite))
        return stopAfter(hdfs.uploadStarted, upload)
    }

    private fun deletes() = requests.filter { it.startsWith("DELETE") }

    private val oldFile = """{"type":"FILE","fileId":1,"length":3,"modificationTime":1}"""

    @Test
    fun `a stopped HDFS upload removes its partial file`() {
        assertEquals(STOPPED, stopHdfsUpload(old = null, creates = true, overwrite = false))
        assertEquals(listOf("DELETE /webhdfs/v1/remote op=DELETE&recursive=false"), deletes())

        val message = stopHdfsUpload(old = oldFile, creates = true, overwrite = true)
        assertEquals("$STOPPED The upload had already replaced the old file. The app removed the incomplete file /remote.", message)
        assertEquals(1, deletes().size)
    }

    @Test
    fun `a stopped HDFS upload does not remove a file that it did not make`() {
        val withoutId = """{"type":"FILE","length":3,"modificationTime":1}"""
        assertEquals(STOPPED, stopHdfsUpload(old = oldFile, creates = false, overwrite = true))
        assertEquals(STOPPED, stopHdfsUpload(old = withoutId, creates = false, overwrite = true))
        assertEquals(emptyList<String>(), deletes())
        // The file of a different program can take the place of the old file.
        assertEquals(STOPPED, stopHdfsUpload(old = oldFile, creates = true, overwrite = false))
        assertEquals(emptyList<String>(), deletes())
    }

    @Test
    fun `a stopped S3 upload to a server that does not read aborts the multipart upload`() {
        val secondPart = CountDownLatch(1)
        val base = serve {
            if (it.requestURI.query.orEmpty().contains("partNumber=2")) {
                secondPart.countDown()
                testEnd.await()
            }
            it.requestBody.readBytes()
            it.responseHeaders.add("ETag", "tag")
            if (it.requestURI.query == "uploads") it.startMultipart() else it.reply(200)
        }
        val upload = start("s3.upload", s3(base) + mapOf("source" to source().path, "overwrite" to true))
        assertEquals(STOPPED, stopAfter(secondPart, upload))
        assertEquals("DELETE /b/remote uploadId=up-1", requests.last())
        assertTrue(requests.none { it == "POST /b/remote uploadId=up-1" })
    }

    @Test
    fun `a stopped SFTP transfer keeps the old file and the shared connection`() {
        val target = File(dir, "target").apply { writeText("old") }
        val source = source()
        val transfers = listOf(
            "sftp.upload" to sftp(target) + mapOf("source" to source.path, "overwrite" to true),
            "sftp.download" to sftp(source) + ("dest" to target.path),
        )
        onProgress = { cancel() }
        for ((method, params) in transfers) {
            assertEquals(STOPPED, stoppedMessage(start(method, params)), method)
            assertEquals("old", target.readText())
            assertEquals(setOf("source", "target"), dir.list()?.toSet())
        }
        assertTrue(dispatcher.call("sftp.home", mapOf("sshHost" to HOST)).has("result"))
        assertEquals(1, processes.size)
    }

    @Test
    fun `a stop ends an SFTP download from a silent server without a new connection`() {
        sftpPool.use(HOST, repeat = false) { it.timeoutMs = 3000 }
        val ready = CountDownLatch(1)
        onProgress = {
            if (ready.count > 0) ProcessBuilder("kill", "-STOP", "${processes.single().pid()}").start().waitFor()
            ready.countDown()
        }
        val download = start("sftp.download", sftp(source()) + ("dest" to File(dir, "dest").path))
        assertEquals(STOPPED, stopAfter(ready, download))
        assertEquals(1, processes.size)
        assertEquals(listOf("source"), dir.list()?.toList())
    }

    @Test
    fun `cancel of an unknown transfer stops nothing`() {
        assertEquals("false", cancel("unknown").toString())
    }

    @Test
    fun `a stop between two steps prevents the next step`() {
        val transfers = Transfers(mapper)
        val params = mapper.createObjectNode().put("transferId", ID)
        val error = assertThrows(RpcException::class.java) {
            transfers.run(params) { transfer ->
                transfers.stop(ID)
                transfer.interruptible { error("The next step started") }
            }
        }
        assertEquals(RpcErrorCodes.TRANSFER_STOPPED, error.code)
    }

    @Test
    fun `a transfer that is complete before the stop has an effect gives its result`() {
        val transfers = Transfers(mapper)
        val params = mapper.createObjectNode().put("transferId", ID)
        val result = transfers.run(params) { transfer -> transfer.interruptible { transfers.stop(ID); "complete" } }
        assertEquals("complete", result)
        assertFalse(Thread.currentThread().isInterrupted)
    }
}
