package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.AzureUploadHandler
import dev.centraldata.sidecar.handlers.HdfsDownloadHandler
import dev.centraldata.sidecar.handlers.HdfsUploadHandler
import dev.centraldata.sidecar.handlers.S3UploadHandler
import dev.centraldata.sidecar.handlers.SftpPool
import dev.centraldata.sidecar.handlers.Transfers
import dev.centraldata.sidecar.handlers.registerAzure
import dev.centraldata.sidecar.handlers.registerS3
import dev.centraldata.sidecar.handlers.registerSftp
import dev.centraldata.sidecar.handlers.registerTransfers
import java.io.File
import java.net.InetSocketAddress
import java.time.Duration
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CopyOnWriteArraySet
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
private val NOT_OWNER = """{"RemoteException":{"message":"Not the owner."}}""".toByteArray()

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
            registerAzure(it, mapper, transfers)
            registerSftp(it, mapper, transfers, sftpPool)
            it.register("s3.upload", S3UploadHandler(mapper, transfers, PART_BYTES.toLong(), PART_BYTES.toLong()))
            it.register("azure.upload", AzureUploadHandler(mapper, transfers, PART_BYTES.toLong(), PART_BYTES.toLong()))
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

    private fun azure(base: String) = mapOf("endpoint" to "$base/account", "container" to "b", "key" to "remote",
        "username" to "account", "password" to "c2VjcmV0")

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
                it.requestURI.query.orEmpty().contains("RENAME") -> it.reply("""{"boolean":true}""")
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

    private fun HttpExchange.replyCreated() {
        responseHeaders.add("x-ms-request-id", "1")
        reply(201)
    }

    private fun HttpExchange.sendBlobRange() {
        val (first, last) = requestHeaders.getFirst("x-ms-range").removePrefix("bytes=").split("-").map { it.toInt() }
        responseHeaders.add("Content-Range", "bytes $first-$last/$FILE_BYTES")
        responseHeaders.add("ETag", "tag")
        responseHeaders.add("x-ms-request-id", "1")
        reply(206, content.copyOfRange(first, last + 1))
    }

    @Test
    fun `the progress of an Azure transfer goes up to the total`() {
        val base = serve {
            it.requestBody.readBytes()
            if (it.requestMethod == "GET") return@serve it.sendBlobRange()
            it.replyCreated()
        }
        val dest = File(dir, "dest")
        assertProgress("azure.download", azure(base) + ("dest" to dest.path))
        assertArrayEquals(content, dest.readBytes())
        assertProgress("azure.upload", azure(base) + mapOf("source" to source().path, "overwrite" to true))
    }

    @Test
    fun `a stopped Azure download from a silent server keeps the old file`() {
        val ready = CountDownLatch(1)
        val base = serve {
            if (requests.size == 1) return@serve it.sendBlobRange()
            ready.countDown()
            it.sendHalf()
        }
        val dest = File(dir, "dest").apply { writeText("old") }
        assertEquals(STOPPED, stopAfter(ready, start("azure.download", azure(base) + ("dest" to dest.path))))
        assertEquals("old", dest.readText())
        assertEquals(listOf("dest"), dir.list()?.toList())
    }

    @Test
    fun `a stopped Azure upload does not commit its blocks`() {
        val secondBlock = CountDownLatch(1)
        val base = serve {
            if (requests.size == 2) {
                secondBlock.countDown()
                testEnd.await()
            }
            it.requestBody.readBytes()
            it.replyCreated()
        }
        val upload = start("azure.upload", azure(base) + mapOf("source" to source().path, "overwrite" to true))
        assertEquals(STOPPED, stopAfter(secondBlock, upload))
        assertTrue(requests.none { "blocklist" in it }, requests.toString())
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

    /** An HDFS in memory. Without [supportsOverwrite], it ignores the rename options as HttpFS does. */
    private inner class FakeHdfs(private val supportsOverwrite: Boolean = true, vararg old: Pair<String, String>) {
        val files: MutableMap<String, String> = ConcurrentHashMap(old.toMap())
        val folders = CopyOnWriteArraySet<String>()
        var beforeCreate: () -> Unit = {}
        var onData: () -> Unit = {}
        var onRename: (from: String, to: String) -> Unit = { _, _ -> }
        var allowRename: (from: String, to: String) -> Boolean = { _, _ -> true }
        /** A gateway without UTF-8 gives a different name to the NameNode. */
        var changeName: (String) -> String = { it }
        var allowDelete = true
        val permissions: MutableMap<String, String> = ConcurrentHashMap()
        var allowSetPermission = true
        /** The permission of each new file. */
        var newPermission: String? = null
        /** The entries as GETACLSTATUS gives them, without the mask. */
        val acls: MutableMap<String, List<String>> = ConcurrentHashMap()
        var allowSetAcl = true
        /** The entries that each new file gets from the default ACL of its folder. */
        var defaultAcl: List<String>? = null

        fun answer(exchange: HttpExchange) {
            val path = exchange.requestURI.path.removePrefix("/webhdfs/v1").removePrefix("/data")
            if (exchange.requestURI.path.startsWith("/data")) return receive(exchange, path)
            val query = exchange.requestURI.query.split("&").associate { it.substringBefore("=") to it.substringAfter("=") }
            when (query["op"]) {
                "GETFILESTATUS" -> status(exchange, path)
                "SETPERMISSION" -> setPermission(exchange, path, query.getValue("permission"))
                "GETACLSTATUS" -> exchange.reply(mapper.writeValueAsString(
                    mapOf("AclStatus" to mapOf("entries" to acls[path].orEmpty(), "permission" to permissions[path]))))
                "SETACL" -> if (allowSetAcl) exchange.reply(200) else exchange.reply(403, NOT_OWNER)
                "CREATE" -> exchange.reply("""{"Location":"http://127.0.0.1:${exchange.localAddress.port}/data$path"}""")
                "RENAME" -> rename(exchange, path, changeName(query.getValue("destination")), query["renameoptions"] == "OVERWRITE")
                "DELETE" -> if (allowDelete) exchange.replyBoolean(files.remove(path) != null) else exchange.reply(403)
            }
        }

        private fun HttpExchange.replyBoolean(value: Boolean) = reply("""{"boolean":$value}""")

        private fun status(exchange: HttpExchange, path: String) = when (path) {
            in folders -> exchange.reply("""{"FileStatus":{"type":"DIRECTORY"}}""")
            in files -> {
                val permission = permissions[path]?.let { ""","permission":"$it"""" }.orEmpty()
                val aclBit = if (path in acls) ""","aclBit":true""" else ""
                exchange.reply("""{"FileStatus":{"type":"FILE"$permission$aclBit}}""")
            }
            else -> exchange.reply(404)
        }

        private fun setPermission(exchange: HttpExchange, path: String, permission: String) {
            if (!allowSetPermission) return exchange.reply(403, NOT_OWNER)
            permissions[path] = permission
            exchange.reply(200)
        }

        private fun receive(exchange: HttpExchange, path: String) {
            beforeCreate()
            files[path] = ""
            newPermission?.let { permissions[path] = it }
            defaultAcl?.let { acls[path] = it }
            onData()
            files[path] = exchange.requestBody.readBytes().decodeToString()
            exchange.reply(201)
        }

        private fun rename(exchange: HttpExchange, from: String, to: String, overwrite: Boolean) {
            onRename(from, to)
            val replaces = overwrite && supportsOverwrite
            val source = if (from in folders) folders else files.keys
            val isPossible = from in source && allowRename(from, to) && (if (replaces) to !in folders else to !in files)
            val target = if (to in folders) "$to/${from.substringAfterLast('/')}" else to
            if (isPossible && folders.remove(from)) folders += target else if (isPossible) files[target] = files.remove(from)!!
            // The NameNode gives no body for a rename with options.
            if (replaces) exchange.reply(if (isPossible) 200 else 403) else exchange.replyBoolean(isPossible)
        }
    }

    private fun hdfsUpload(hdfs: FakeHdfs, overwrite: Boolean, path: String = "/remote") = start("hdfs.upload",
        hdfs(serve(hdfs::answer)) + mapOf("path" to path, "overwrite" to overwrite,
            "source" to File(dir, "source").apply { writeText("new") }.path))

    private fun Future<Outcome>.error(): String = get(WAIT_SECONDS, TimeUnit.SECONDS).response.at("/error/message").asText()

    /** Stops the upload when the server has a part of the new file. */
    private fun stopHdfsUpload(hdfs: FakeHdfs, overwrite: Boolean): String {
        val uploadStarted = CountDownLatch(1)
        val change = hdfs.onData
        hdfs.onData = {
            change()
            uploadStarted.countDown()
            testEnd.await()
        }
        return stopAfter(uploadStarted, hdfsUpload(hdfs, overwrite))
    }

    @Test
    fun `an HDFS upload replaces a file only with overwrite`() {
        for (supportsOverwrite in listOf(true, false)) {
            val hdfs = FakeHdfs(supportsOverwrite, "/remote" to "old")
            requests.clear()
            assertEquals("/remote already exists.", hdfsUpload(hdfs, overwrite = false).error())
            assertEquals(listOf("GET /webhdfs/v1/remote op=GETFILESTATUS"), requests)
            assertEquals("", hdfsUpload(hdfs, overwrite = true).error())
            assertEquals(mapOf("/remote" to "new"), hdfs.files)
        }
    }

    private fun queries(operation: String): List<String> =
        requests.filter { "op=$operation" in it }.map { it.substringAfter("op=$operation") }

    @Test
    fun `an HDFS overwrite keeps the permission of the old file`() {
        // The octal text has no zeros at the start. Some servers add bits for an ACL or an encrypted file.
        val permissions = listOf(
            Triple("600", "600", "600"), Triple("44", "000", "044"), Triple("0", "000", "000"),
            Triple("1755", "1700", "1755"), Triple("10640", "600", "640"))
        for ((old, duringTransfer, expected) in permissions) {
            requests.clear()
            val hdfs = FakeHdfs(old = arrayOf("/remote" to "old")).apply { this.permissions["/remote"] = old }
            assertEquals("", hdfsUpload(hdfs, overwrite = true).error())
            assertEquals(mapOf("/remote" to "new"), hdfs.files)
            assertTrue("&permission=$duringTransfer" in queries("CREATE").single(), requests.toString())
            // A server without ACLs refuses this request.
            assertEquals(emptyList<String>(), queries("SETACL"))
            assertEquals(listOf("&permission=$expected"), queries("SETPERMISSION"))
            assertTrue(requests.indexOfFirst { "op=SETPERMISSION" in it } < requests.indexOfFirst { "op=RENAME" in it })
        }
    }

    @Test
    fun `an HDFS upload of a new file uses the default permission of the server`() {
        assertEquals("", hdfsUpload(FakeHdfs(), overwrite = true).error())
        assertTrue(requests.none { "permission" in it.lowercase() }, requests.toString())
    }

    @Test
    fun `an HDFS overwrite stops when it cannot keep the permission`() {
        val hdfs = FakeHdfs(old = arrayOf("/remote" to "old")).apply {
            permissions["/remote"] = "600"
            allowSetPermission = false
        }
        assertEquals("The app could not give the new file the permission 600 of /remote, so the old file stays. Not the owner.",
            hdfsUpload(hdfs, overwrite = true).error())
        assertEquals(mapOf("/remote" to "old"), hdfs.files)
    }

    // Ozone gives all files the same permission, and it has no request to change it.
    @Test
    fun `an HDFS overwrite does not set a permission that the new file already has`() {
        val hdfs = FakeHdfs(old = arrayOf("/remote" to "old")).apply {
            permissions["/remote"] = "666"
            newPermission = "666"
            allowSetPermission = false
        }
        assertEquals("", hdfsUpload(hdfs, overwrite = true).error())
        assertEquals(mapOf("/remote" to "new"), hdfs.files)
    }

    private fun hdfsWithDefaultAcl() = FakeHdfs(old = arrayOf("/remote" to "old")).apply {
        permissions["/remote"] = "640"
        defaultAcl = listOf("user:bob:rwx", "group::r-x", "group:etl:r-x")
    }

    @Test
    fun `an HDFS overwrite of a file without an ACL does not keep the default ACL of the folder`() {
        val hdfs = hdfsWithDefaultAcl()
        assertEquals("", hdfsUpload(hdfs, overwrite = true).error())
        assertEquals(mapOf("/remote" to "new"), hdfs.files)
        // An ACL with only these three entries is the same as no ACL.
        assertEquals(listOf("&aclspec=user::rw-,group::r--,other::---"), queries("SETACL"))
        assertEquals(listOf("&permission=640"), queries("SETPERMISSION"))
        val operations = listOf("SETACL", "SETPERMISSION", "RENAME").map { name -> requests.indexOfFirst { "op=$name" in it } }
        assertEquals(operations.sorted(), operations)
        assertTrue("/remote " !in requests[operations.first()], requests.toString())
    }

    @Test
    fun `an HDFS overwrite stops when it cannot remove the default ACL of the folder`() {
        val hdfs = hdfsWithDefaultAcl().apply { allowSetAcl = false }
        assertEquals("The app could not give the new file the permission 640 of /remote, so the old file stays. Not the owner.",
            hdfsUpload(hdfs, overwrite = true).error())
        assertEquals(mapOf("/remote" to "old"), hdfs.files)
    }

    @Test
    fun `a new HDFS file keeps the default ACL of its folder`() {
        val hdfs = hdfsWithDefaultAcl().apply { files.clear() }
        assertEquals("", hdfsUpload(hdfs, overwrite = true).error())
        assertEquals(emptyList<String>(), queries("SETACL") + queries("SETPERMISSION"))
    }

    private fun hdfsWithAcl() = FakeHdfs(old = arrayOf("/remote" to "old")).apply {
        permissions["/remote"] = "1664"
        acls["/remote"] = listOf("user:bob:rw-", "user:eve:---", "group::---")
    }

    @Test
    fun `an HDFS overwrite keeps the ACL of the old file`() {
        val hdfs = hdfsWithAcl()
        assertEquals("", hdfsUpload(hdfs, overwrite = true).error())
        assertEquals(mapOf("/remote" to "new"), hdfs.files)
        val acl = "user::rw-,user:bob:rw-,user:eve:---,group::---,mask::rw-,other::r--"
        assertEquals(listOf("&aclspec=$acl"), queries("SETACL"))
        assertEquals(emptyList<String>(), queries("SETPERMISSION"))
        val setAcl = requests.indexOfFirst { "op=SETACL" in it }
        assertTrue("/remote " !in requests[setAcl], requests.toString())
        assertTrue(setAcl < requests.indexOfFirst { "op=RENAME" in it })
    }

    @Test
    fun `a new HDFS file is open only to its owner until it has the ACL of the old file`() {
        assertEquals("", hdfsUpload(hdfsWithAcl(), overwrite = true).error())
        assertTrue("&permission=1600" in queries("CREATE").single(), requests.toString())
    }

    @Test
    fun `an HDFS overwrite stops when it cannot keep the ACL`() {
        val hdfs = hdfsWithAcl().apply { allowSetAcl = false }
        assertEquals("The app could not give the new file the ACL of /remote, so the old file stays. Not the owner.",
            hdfsUpload(hdfs, overwrite = true).error())
        assertEquals(mapOf("/remote" to "old"), hdfs.files)
    }

    @Test
    fun `an HDFS upload to the path of a folder is refused`() {
        val hdfs = FakeHdfs()
        hdfs.folders += "/remote"
        assertEquals("/remote is a folder and not a file.", hdfsUpload(hdfs, overwrite = true).error())
        // A rename to this folder would move the new file into it.
        hdfs.folders.clear()
        hdfs.onData = { hdfs.folders += "/remote" }
        assertEquals("/remote is a folder and not a file.", hdfsUpload(hdfs, overwrite = true).error())
        assertEquals(emptyMap<String, String>(), hdfs.files)
    }

    @Test
    fun `an HDFS upload keeps a file that a different program creates during the upload`() {
        val hdfs = FakeHdfs()
        hdfs.onData = { hdfs.files["/remote"] = "other" }
        assertEquals("/remote already exists.", hdfsUpload(hdfs, overwrite = false).error())
        hdfs.files.clear()
        hdfs.onData = {}
        hdfs.onRename = { _, to -> hdfs.files[to] = "other" }
        assertEquals("/remote already exists.", hdfsUpload(hdfs, overwrite = false).error())
        assertEquals(mapOf("/remote" to "other"), hdfs.files)
    }

    @Test
    fun `a stopped HDFS upload keeps a file that a different program creates`() {
        val hdfs = FakeHdfs()
        hdfs.onData = { hdfs.files["/remote"] = "" }
        assertEquals(STOPPED, stopHdfsUpload(hdfs, overwrite = false))
        assertEquals(mapOf("/remote" to ""), hdfs.files)
    }

    @Test
    fun `a stopped HDFS overwrite keeps the old file and leaves no temporary file`() {
        val hdfs = FakeHdfs(old = arrayOf("/remote" to "old"))
        assertEquals(STOPPED, stopHdfsUpload(hdfs, overwrite = true))
        assertEquals(mapOf("/remote" to "old"), hdfs.files)
    }

    @Test
    fun `a stopped HDFS upload removes a temporary file that appears after the stop`() {
        val hdfs = FakeHdfs()
        val dataArrived = CountDownLatch(1)
        hdfs.beforeCreate = {
            dataArrived.countDown()
            Thread.sleep(300)
        }
        hdfs.onData = { testEnd.await() }
        assertEquals(STOPPED, stopAfter(dataArrived, hdfsUpload(hdfs, overwrite = false)))
        Thread.sleep(300)
        assertEquals(emptyMap<String, String>(), hdfs.files)
    }

    @Test
    fun `an HDFS upload names a temporary file that it cannot remove`() {
        val hdfs = FakeHdfs().apply { allowDelete = false }
        val stopped = stopHdfsUpload(hdfs, overwrite = false)
        assertEquals("$STOPPED\nThe app could not remove the temporary file ${hdfs.files.keys.single()}.", stopped)
        hdfs.files.clear()
        hdfs.onData = { hdfs.files["/remote"] = "other" }
        val failed = hdfsUpload(hdfs, overwrite = false).error()
        val temp = hdfs.files.keys.single { it != "/remote" }
        assertEquals("/remote already exists.\nThe app could not remove the temporary file $temp.", failed)
    }

    @Test
    fun `an HDFS upload fails when a folder appears at its path during the replace`() {
        val hdfs = FakeHdfs(supportsOverwrite = false, "/remote" to "old")
        hdfs.onRename = { _, _ -> if ("/remote" !in hdfs.files) hdfs.folders += "/remote" }
        val backup = hdfsUpload(hdfs, overwrite = true).error().substringAfter("look for it in ").removeSuffix(".")
        assertEquals(mapOf(backup to "old"), hdfs.files)
    }

    @Test
    fun `an HDFS overwrite does not move a folder that replaces the old file`() {
        for (supportsOverwrite in listOf(true, false)) {
            val hdfs = FakeHdfs(supportsOverwrite, "/remote" to "old")
            hdfs.onRename = { _, _ -> if (hdfs.files.remove("/remote") != null) hdfs.folders += "/remote" }
            assertEquals("/remote is a folder and not a file.", hdfsUpload(hdfs, overwrite = true).error())
            assertEquals(setOf("/remote"), hdfs.folders.toSet())
            assertEquals(emptyMap<String, String>(), hdfs.files)
        }
    }

    @Test
    fun `an HDFS upload tells when the server changed the letters of the name`() {
        // The first change comes from a gateway without UTF-8, and the second one from Ozone.
        for ((path, changed) in listOf("/đơn.csv" to "/??.csv", "/a'b.csv" to "/a&apos;b.csv")) {
            val hdfs = FakeHdfs().apply { changeName = { if (it == path) changed else it } }
            assertEquals("The app renamed the file to $path, but it could not check the result. " +
                "HDFS has no file with this name. A server or a gateway can change special letters of a name.",
                hdfsUpload(hdfs, overwrite = false, path = path).error())
            assertEquals("", hdfsUpload(FakeHdfs(), overwrite = false, path = path).error())
        }
    }

    @Test
    fun `an HDFS server without rename options gets the old file back after a failure`() {
        val hdfs = FakeHdfs(supportsOverwrite = false, "/remote" to "old")
        hdfs.allowRename = { from, to -> to != "/remote" || hdfs.files[from] == "old" }
        val message = hdfsUpload(hdfs, overwrite = true).error()
        assertTrue(message.startsWith("HDFS did not rename "), message)
        assertEquals(mapOf("/remote" to "old"), hdfs.files)

        hdfs.allowRename = { _, to -> to != "/remote" }
        val backup = hdfsUpload(hdfs, overwrite = true).error().substringAfter("look for it in ").removeSuffix(".")
        assertEquals(mapOf(backup to "old"), hdfs.files)
    }

    @Test
    fun `a stop has no effect when an HDFS upload replaces the file`() {
        val hdfs = FakeHdfs(old = arrayOf("/remote" to "old"))
        val stopped = CopyOnWriteArrayList<Boolean>()
        hdfs.onRename = { _, _ -> stopped += cancel().asBoolean() }
        assertEquals("", hdfsUpload(hdfs, overwrite = true).error())
        assertEquals(listOf(false), stopped)
        assertEquals(mapOf("/remote" to "new"), hdfs.files)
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
