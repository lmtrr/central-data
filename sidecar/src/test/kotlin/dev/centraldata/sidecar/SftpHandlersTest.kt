package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.DELETE_BATCH_FILES
import dev.centraldata.sidecar.handlers.PreviewLimits
import dev.centraldata.sidecar.handlers.SftpPool
import dev.centraldata.sidecar.handlers.Transfers
import dev.centraldata.sidecar.handlers.registerSftp
import dev.centraldata.sidecar.handlers.sftpArguments
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import java.time.Duration
import java.util.concurrent.Callable
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

internal val SERVER_PROGRAMS = listOf("/usr/libexec/sftp-server", "/usr/lib/openssh/sftp-server")
private const val HOST = "test-host"
private const val LARGE_FILE_BYTES = 5_000_000
private const val PARALLEL_FILES = 4
private const val WAIT_SECONDS = 10L
private const val TRANSFER_ID = "delete-1"

class SftpHandlersTest {
    @TempDir lateinit var dir: Path
    private val mapper = ObjectMapper().registerKotlinModule()
    private val processes = CopyOnWriteArrayList<Process>()
    private val server = dispatcher(SftpPool { startServer() })

    @AfterEach
    fun stop() = processes.forEach { it.destroy() }

    private fun startServer(vararg options: String): Process {
        val program = SERVER_PROGRAMS.firstOrNull { File(it).canExecute() } ?: error("sftp-server is not installed")
        return ProcessBuilder(program, *options).start().also { processes += it }
    }

    private fun startScript(script: String): Process =
        ProcessBuilder("sh", "-c", script).start().also { processes += it }

    private fun dispatcher(pool: SftpPool, limits: PreviewLimits = PreviewLimits(), transfers: Transfers = Transfers(mapper),
                           cleanupTime: Duration = Duration.ofSeconds(WAIT_SECONDS)) =
        Dispatcher(mapper).also { registerSftp(it, mapper, transfers, pool, limits, cleanupTime) }

    private fun Dispatcher.call(method: String, vararg params: Pair<String, Any>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatch(mapper.writeValueAsString(
            mapOf("id" to 1, "method" to method, "params" to mapOf("sshHost" to HOST) + params)))))

    private fun Dispatcher.result(method: String, vararg params: Pair<String, Any>): JsonNode {
        val response = call(method, *params)
        return response.get("result") ?: error(response.toString())
    }

    private fun Dispatcher.failure(method: String, vararg params: Pair<String, Any>): String =
        call(method, *params).at("/error/message").asText()

    private fun path(name: String): String = dir.resolve(name).toString()

    private fun write(name: String, text: String): Path = Files.writeString(dir.resolve(name), text)

    private fun setMode(file: Path, mode: String) {
        Files.setPosixFilePermissions(file, PosixFilePermissions.fromString(mode))
    }

    private fun mode(file: Path): String = PosixFilePermissions.toString(Files.getPosixFilePermissions(file))

    private fun names(folder: Path = dir): Set<String> = folder.toFile().list().orEmpty().toSet()

    @Test
    fun `home gives the folder of the login`() {
        assertEquals(Path.of("").toRealPath().toString(), server.result("sftp.home").get("path").asText())
    }

    @Test
    fun `list gives folders first and shows the target of a link`() {
        Files.createDirectory(dir.resolve("Folder"))
        setMode(write("b.txt", "12345"), "rwxr-x---")
        write("A.txt", "")
        Files.createSymbolicLink(dir.resolve("a-link"), Path.of("Folder"))
        Files.createSymbolicLink(dir.resolve("c-link"), Path.of("b.txt"))
        Files.createSymbolicLink(dir.resolve("broken"), Path.of("missing"))

        val items = server.result("sftp.list", "path" to "$dir/")

        assertEquals(
            listOf("a-link DIRECTORY true", "Folder DIRECTORY false", "A.txt FILE false", "b.txt FILE false",
                "broken OTHER true", "c-link FILE true"),
            items.map { "${it["pathSuffix"].asText()} ${it["type"].asText()} ${it["link"].asBoolean()}" })
        assertEquals(5, items.last()["length"].asInt())
        val file = items[3]
        val source = dir.resolve("b.txt")
        assertEquals(path("b.txt"), file["path"].asText())
        assertEquals("750", file["permission"].asText())
        assertEquals(5, file["length"].asInt())
        assertEquals(Files.getAttribute(source, "unix:uid").toString(), file["owner"].asText())
        assertEquals(Files.getAttribute(source, "unix:gid").toString(), file["group"].asText())
        assertEquals(Files.getLastModifiedTime(source).to(TimeUnit.SECONDS) * 1000, file["modificationTime"].asLong())
    }

    @Test
    fun `read does not end in the middle of a character`() {
        write("t.txt", "xcaf\u00e9")
        val chunk = server.result("sftp.read", "path" to path("t.txt"), "offset" to 1, "length" to 4)
        assertEquals(mapper.readTree("""{"offset":1,"bytes":3,"binary":false,"text":"caf"}"""), chunk)
    }

    @Test
    fun `preview reads a small file and a file above the limit`() {
        write("t.csv", "id,name\n" + "1,a\n".repeat(1000))
        val limited = dispatcher(SftpPool { startServer() }, PreviewLimits(fileBytes = 100, blockBytes = 64))
        for (dispatcher in listOf(server, limited)) {
            val rows = dispatcher.result("sftp.preview", "path" to path("t.csv"), "limit" to 2).get("rows")
            assertEquals("""[["1","a"],["1","a"]]""", rows.toString())
        }
    }

    @Test
    fun `download replaces the local file with the complete remote file`() {
        val content = Random(1).nextBytes(LARGE_FILE_BYTES)
        Files.write(dir.resolve("remote"), content)
        val dest = write("local", "old")
        val result = server.result("sftp.download", "path" to path("remote"), "dest" to dest.toString())
        assertEquals(LARGE_FILE_BYTES, result.get("bytes").asInt())
        assertArrayEquals(content, Files.readAllBytes(dest))
        assertEquals(setOf("remote", "local"), names())
    }

    @Test
    fun `a download keeps the permission of the local file that it replaces`() {
        write("remote", "new")
        val dest = write("local", "old")
        setMode(dest, "rw-------")
        server.result("sftp.download", "path" to path("remote"), "dest" to dest.toString())
        assertEquals("rw-------", mode(dest))
    }

    @Test
    fun `download saves the files of a folder with its subfolders and replaces no file`() {
        Files.createDirectories(dir.resolve("remote/day=1"))
        write("remote/_SUCCESS", "")
        write("remote/day=1/part-0", "rows")
        val folder = path("out")
        fun params(vararg names: String) =
            arrayOf("path" to path("remote/${names.joinToString("/")}"), "folder" to folder, "relativePath" to names)

        assertEquals(0L, server.result("sftp.download", *params("_SUCCESS"))["bytes"].asLong())
        assertEquals(4L, server.result("sftp.download", *params("day=1", "part-0"))["bytes"].asLong())

        assertEquals("$folder/day=1/part-0 already exists.", server.failure("sftp.download", *params("day=1", "part-0")))
        assertEquals("rows", Files.readString(dir.resolve("out/day=1/part-0")))
        assertEquals(setOf("_SUCCESS", "day=1"), names(dir.resolve("out")))
        assertEquals(setOf("part-0"), names(dir.resolve("out/day=1")))
    }

    @Test
    fun `upload writes a new file`() {
        val content = Random(1).nextBytes(LARGE_FILE_BYTES)
        val source = Files.write(dir.resolve("local"), content)
        val result = server.result("sftp.upload", "path" to path("remote"), "source" to source.toString())
        assertEquals(LARGE_FILE_BYTES, result.get("bytes").asInt())
        assertArrayEquals(content, Files.readAllBytes(dir.resolve("remote")))
        assertEquals(setOf("remote", "local"), names())
    }

    @Test
    fun `upload changes an existing file only with overwrite`() {
        val source = write("local", "new")
        val target = write("remote", "old")
        val message = server.failure("sftp.upload", "path" to target.toString(), "source" to source.toString())
        assertTrue(message.contains("already exists"), message)
        assertEquals("old", Files.readString(target))
    }

    @Test
    fun `an overwrite keeps the permission and the link`() {
        val withoutPosixRename = dispatcher(SftpPool { startServer("-P", "posix-rename") })
        val source = write("local", "new")
        val link = Files.createSymbolicLink(dir.resolve("link"), Path.of("remote"))
        for (dispatcher in listOf(server, withoutPosixRename)) {
            val target = write("remote", "old")
            setMode(target, "rwxrwx-w-")
            dispatcher.result("sftp.upload", "path" to link.toString(), "source" to source.toString(), "overwrite" to true)
            assertTrue(Files.isSymbolicLink(link))
            assertEquals("new", Files.readString(target))
            assertEquals("rwxrwx-w-", mode(target))
            assertEquals(setOf("local", "remote", "link"), names())
        }
    }

    @Test
    fun `a failed upload keeps the old file and removes the temporary file`() {
        val dispatcher = dispatcher(SftpPool { startServer("-P", "setstat") })
        val source = write("local", "new")
        val target = write("remote", "old")
        val message = dispatcher.failure(
            "sftp.upload", "path" to target.toString(), "source" to source.toString(), "overwrite" to true)
        assertEquals("Could not upload $target: permission denied.", message)
        assertEquals("old", Files.readString(target))
        assertEquals(setOf("local", "remote"), names())
    }

    @Test
    fun `an overwrite that the server refuses at the end keeps the old file`() {
        // The server advertises posix-rename also when it is not available, so this changes the name in its answer.
        val hidePosixRename = "\$|=1; while (sysread(STDIN, \$b, 65536)) { \$b =~ s/posix-rename/posix-hidden/; print \$b }"
        val program = SERVER_PROGRAMS.first { File(it).canExecute() }
        val dispatcher = dispatcher(SftpPool { startScript("$program -P rename | perl -e '$hidePosixRename'") })
        val source = write("local", "new")
        val target = write("remote", "old")
        dispatcher.failure("sftp.upload", "path" to target.toString(), "source" to source.toString(), "overwrite" to true)
        assertEquals(setOf("local", "remote"), names())
        assertEquals("old", Files.readString(target))
    }

    /** Hides posix-rename, and runs [action] in perl for the second rename. The variable b has the request. */
    private fun startWithSecondRename(action: String): Process {
        val change = "\$|=1; while (sysread(STDIN, \$b, 65536)) { if (\$b =~ /^.{4}\\x12/s && ++\$n == 2) { $action } print \$b }"
        val hidePosixRename = "\$|=1; while (sysread(STDIN, \$b, 65536)) { \$b =~ s/posix-rename/posix-hidden/; print \$b }"
        val program = SERVER_PROGRAMS.first { File(it).canExecute() }
        return startScript("perl -e '$change' | $program | perl -e '$hidePosixRename'")
    }

    @Test
    fun `an overwrite restores the old file when the server refuses the new file`() {
        val dispatcher = dispatcher(SftpPool { startWithSecondRename("\$b =~ s/[.]part/.none/;") })
        val source = write("local", "new")
        val target = write("remote", "old")
        val message = dispatcher.failure(
            "sftp.upload", "path" to target.toString(), "source" to source.toString(), "overwrite" to true)
        assertEquals("Could not upload $target: no such file or folder.", message)
        assertEquals(setOf("local", "remote"), names())
        assertEquals("old", Files.readString(target))
    }

    @Test
    fun `an overwrite that loses the connection tells where the old content is`() {
        val dispatcher = dispatcher(SftpPool { startWithSecondRename("exit;") })
        val source = write("local", "new")
        val target = write("remote", "old")
        val message = dispatcher.failure(
            "sftp.upload", "path" to target.toString(), "source" to source.toString(), "overwrite" to true)
        val backup = Path.of(message.substringAfter("look for it in ").removeSuffix("."))
        assertEquals("old", Files.readString(backup), message)
    }

    /** Uploads to the path "remote". The first connection ends during the write. */
    private fun uploadWithLostConnection(startSecond: () -> Process): String {
        val source = Files.write(dir.resolve("local"), Random(1).nextBytes(LARGE_FILE_BYTES))
        val transfers = Transfers(mapper, { _, _ -> processes.first().run { destroy(); waitFor() } }, Duration.ZERO)
        val pool = SftpPool { if (processes.isEmpty()) startServer() else startSecond() }
        return dispatcher(pool, transfers = transfers, cleanupTime = Duration.ofSeconds(1))
            .failure("sftp.upload", "path" to path("remote"), "source" to source.toString(), "transferId" to TRANSFER_ID)
    }

    @Test
    fun `an upload that loses the connection removes the temporary file with a new connection`() {
        val message = uploadWithLostConnection { startServer() }
        assertTrue(message.startsWith("The SSH connection to $HOST failed") && "temporary file" !in message, message)
        assertEquals(setOf("local"), names())
        assertEquals(2, processes.size)
    }

    @Test
    fun `an upload names a temporary file that no new connection can remove`() {
        val servers = listOf({ startServer("-P", "remove") }, { startScript("exit 255") }, { startScript("exec sleep 60") })
        for (startSecond in servers) {
            val start = System.nanoTime()
            val message = uploadWithLostConnection(startSecond)
            val temp = names().single { it != "local" }
            assertTrue(message.startsWith("The SSH connection to $HOST failed"), message)
            assertTrue(message.endsWith("\nThe app could not remove the temporary file ${path(temp)}."), message)
            assertTrue(Duration.ofNanos(System.nanoTime() - start) < Duration.ofSeconds(WAIT_SECONDS))
            assertEquals(2, processes.size)
            processes.forEach { it.destroy() }
            processes.clear()
            Files.delete(dir.resolve(temp))
        }
    }

    @Test
    fun `an upload names a temporary file that the server does not remove`() {
        val dispatcher = dispatcher(SftpPool { startServer("-P", "setstat,remove") })
        val source = write("local", "new")
        val target = write("remote", "old")
        val message = dispatcher.failure(
            "sftp.upload", "path" to target.toString(), "source" to source.toString(), "overwrite" to true)
        val temp = names().single { it.endsWith(".part") }
        assertEquals("Could not upload $target: permission denied.\nThe app could not remove the temporary file ${path(temp)}.", message)
    }

    @Test
    fun `an upload that makes no temporary file does not name one`() {
        val dispatcher = dispatcher(SftpPool { startServer("-P", "remove") })
        val source = write("local", "new")
        assertEquals("Could not upload ${path("no/remote")}: no such file or folder.",
            dispatcher.failure("sftp.upload", "path" to path("no/remote"), "source" to source.toString()))
    }

    @Test
    fun `mkdir makes a folder and refuses an existing name`() {
        assertEquals("{}", server.result("sftp.mkdir", "path" to path("new")).toString())
        assertTrue(Files.isDirectory(dir.resolve("new")))
        assertEquals("${path("new")} already exists.", server.failure("sftp.mkdir", "path" to path("new")))
    }

    @Test
    fun `rename moves an item and refuses an existing name`() {
        write("a", "a")
        write("b", "b")
        assertEquals("${path("b")} already exists.",
            server.failure("sftp.rename", "path" to path("a"), "destination" to path("b")))
        assertEquals("{}", server.result("sftp.rename", "path" to path("a"), "destination" to path("c")).toString())
        assertEquals(setOf("b", "c"), names())
    }

    @Test
    fun `a recursive delete does not follow a link`() {
        val keep = Files.createDirectory(dir.resolve("keep"))
        write("keep/file", "x")
        Files.createDirectories(dir.resolve("old/sub"))
        write("old/sub/file", "x")
        Files.createSymbolicLink(dir.resolve("old/sub/link"), keep)
        val link = Files.createSymbolicLink(dir.resolve("link"), keep)

        val message = server.failure("sftp.delete", "path" to path("old"), "recursive" to false)
        assertTrue(message.startsWith("Could not delete ${path("old")}"), message)
        server.result("sftp.delete", "path" to path("old"), "recursive" to true)
        server.result("sftp.delete", "path" to "$link/", "recursive" to true)

        assertEquals(setOf("keep"), names())
        assertEquals(setOf("file"), names(keep))
    }

    /** Deletes the folder "old", and stops the delete when it has deleted [stopAt] items. */
    private fun deleteAndStop(stopAt: Long, pool: SftpPool = SftpPool { startServer() }): Pair<JsonNode, List<JsonNode>> {
        val notifications = mutableListOf<JsonNode>()
        lateinit var transfers: Transfers
        transfers = Transfers(mapper, { _, params ->
            notifications.add(params)
            if (params["done"].asLong() == stopAt) assertTrue(transfers.stop(TRANSFER_ID))
        }, Duration.ZERO)
        val response = dispatcher(pool, transfers = transfers)
            .call("sftp.delete", "path" to path("old"), "recursive" to true, "transferId" to TRANSFER_ID)
        return response to notifications
    }

    private fun assertStopped(message: String, response: JsonNode) {
        assertEquals(RpcErrorCodes.TRANSFER_STOPPED, response.at("/error/code").asInt(), response.toString())
        assertEquals(message, response.at("/error/message").asText())
    }

    @Test
    fun `a stopped folder delete counts all answers of the current batch and keeps the connection`() {
        val old = Files.createDirectory(dir.resolve("old"))
        repeat(2 * DELETE_BATCH_FILES) { write("old/$it", "") }
        val pool = SftpPool { startServer() }
        val (response, notifications) = deleteAndStop(stopAt = 1, pool)
        assertStopped("The app deleted $DELETE_BATCH_FILES items before the stop.", response)
        assertEquals(DELETE_BATCH_FILES, names(old).size)
        assertEquals("""{"id":"$TRANSFER_ID","done":$DELETE_BATCH_FILES,"total":null}""", notifications.last().toString())
        assertEquals(DELETE_BATCH_FILES, dispatcher(pool).result("sftp.list", "path" to path("old")).size())
        assertEquals(1, processes.size)
    }

    @Test
    fun `a stopped folder delete does not start the next folder`() {
        Files.createDirectories(dir.resolve("old/sub"))
        write("old/file", "")
        write("old/sub/file", "")
        assertStopped("The app deleted 1 item before the stop.", deleteAndStop(stopAt = 1).first)
        assertEquals(setOf("sub"), names(dir.resolve("old")))
        assertEquals(setOf("file"), names(dir.resolve("old/sub")))
    }

    @Test
    fun `a stop after the last item does not fail the folder delete`() {
        Files.createDirectories(dir.resolve("old/sub"))
        write("old/sub/file", "")
        assertEquals("{}", deleteAndStop(stopAt = 3).first["result"].toString())
        assertEquals(emptySet<String>(), names())
    }

    @Test
    fun `a failure of a folder delete names the item`() {
        Files.createDirectory(dir.resolve("old"))
        write("old/file", "")
        val withoutRemove = SftpPool { startServer("-P", "remove") }
        assertEquals("Could not delete ${path("old/file")}: permission denied.",
            deleteAndStop(stopAt = 1, withoutRemove).first.at("/error/message").asText())
    }

    @Test
    fun `the root folder cannot be changed`() {
        // No server can start here, so an error in the check cannot change the disk.
        val withoutServer = dispatcher(SftpPool { error("The check did not stop the request") })
        for (root in listOf("/", "//")) {
            assertEquals("The root folder cannot be changed", withoutServer.failure("sftp.setPermission", "path" to root))
        }
        assertEquals("path must not contain the parts . or ..", withoutServer.failure("sftp.setPermission", "path" to "/tmp/.."))
    }

    @Test
    fun `setPermission accepts three or four octal digits`() {
        val folder = Files.createDirectory(dir.resolve("folder"))
        for ((permission, expected) in listOf("1750" to "1750", "640" to "640", "0755" to "755")) {
            server.result("sftp.setPermission", "path" to folder.toString(), "permission" to permission)
            assertEquals(expected, server.result("sftp.list", "path" to dir.toString()).single()["permission"].asText())
        }
        assertEquals("Invalid permission: 888",
            server.failure("sftp.setPermission", "path" to folder.toString(), "permission" to "888"))
    }

    @Test
    fun `the content of an item that is not a regular file is refused`() {
        assertEquals(0, ProcessBuilder("mkfifo", path("pipe.csv")).start().waitFor())
        Files.createDirectory(dir.resolve("folder.csv"))
        for (method in listOf("sftp.read", "sftp.preview", "sftp.download")) {
            val dest = "dest" to path("local")
            assertEquals("${path("pipe.csv")} is not a regular file.", server.failure(method, "path" to path("pipe.csv"), dest))
            assertEquals("${path("folder.csv")} is a folder and not a file.",
                server.failure(method, "path" to path("folder.csv"), dest))
        }
    }

    @Test
    fun `an error of the server has the path and the reason`() {
        assertEquals("Could not read ${path("no")}: no such file or folder.", server.failure("sftp.read", "path" to path("no")))
        val secret = write("secret", "x")
        setMode(secret, "---------")
        assertEquals("Could not read $secret: permission denied.", server.failure("sftp.read", "path" to secret.toString()))
    }

    @Test
    fun `parallel requests share one process and a process that ended is replaced`() {
        val threads = Executors.newFixedThreadPool(8)
        try {
            threads.invokeAll(List(8) { Callable { server.result("sftp.home") } }).forEach { it.get() }
        } finally {
            threads.shutdownNow()
        }
        val first = processes.single()
        first.destroy()
        first.waitFor()
        server.result("sftp.home")
        assertEquals(2, processes.size)
    }

    @Test
    fun `parallel transfers on one connection keep the content of each file`() {
        val contents = List(PARALLEL_FILES) { Random(it).nextBytes(LARGE_FILE_BYTES) }
        contents.forEachIndexed { i, content -> Files.write(dir.resolve("local-$i"), content) }
        val threads = Executors.newFixedThreadPool(PARALLEL_FILES)
        fun inParallel(transfer: (Int) -> JsonNode) =
            threads.invokeAll(contents.indices.map { Callable { transfer(it) } }).forEach { it.get() }
        try {
            inParallel { server.result("sftp.upload", "path" to path("remote-$it"), "source" to path("local-$it")) }
            inParallel {
                server.result("sftp.download", "path" to path("remote-$it"), "folder" to path("out"), "relativePath" to listOf("sub", "$it"))
            }
        } finally {
            threads.shutdownNow()
        }
        contents.forEachIndexed { i, content ->
            assertArrayEquals(content, Files.readAllBytes(dir.resolve("remote-$i")))
            assertArrayEquals(content, Files.readAllBytes(dir.resolve("out/sub/$i")))
        }
        assertEquals(1, processes.size)
    }

    @Test
    fun `only a request without an effect runs again when an old connection does not work`() {
        val pool = SftpPool { startServer() }
        for ((repeat, expectedCalls) in listOf(true to 2, false to 1)) {
            var calls = 0
            pool.use(HOST, repeat) { it.canonicalize(".") }
            val request = {
                pool.use(HOST, repeat) { engine ->
                    if (calls++ == 0) processes.last().run { destroy(); waitFor() }
                    engine.canonicalize(".")
                }
            }
            if (repeat) request() else assertThrows(RuntimeException::class.java) { request() }
            assertEquals(expectedCalls, calls)
        }
    }

    @Test
    fun `a connection closes after the idle time but not during a request`() {
        val pool = SftpPool(idleTime = Duration.ofMillis(100)) { startServer() }
        pool.use(HOST, repeat = false) { engine ->
            Thread.sleep(500)
            engine.canonicalize(".")
        }
        assertTrue(processes.single().waitFor(WAIT_SECONDS, TimeUnit.SECONDS))
    }

    @Test
    fun `a connection from before the sleep of the computer is not used again`() {
        var now = 0L
        val pool = SftpPool(idleTime = Duration.ofMinutes(5), clock = { now }) { startServer() }
        fun request() = pool.use(HOST, repeat = false) { it.canonicalize(".") }

        request()
        now += Duration.ofMinutes(4).toMillis()
        request()
        now += Duration.ofMinutes(4).toMillis()
        request()
        assertEquals(1, processes.size)

        now += Duration.ofHours(8).toMillis()
        request()
        assertEquals(2, processes.size)
        assertTrue(processes.first().waitFor(WAIT_SECONDS, TimeUnit.SECONDS))
    }

    @Test
    fun `the error of ssh is in the message`() {
        val dispatcher = dispatcher(SftpPool { startScript("echo 'me@host: Permission denied (publickey).' >&2; exit 255") })
        assertEquals("The SFTP connection to $HOST did not start: me@host: Permission denied (publickey).\n" +
            "The app uses your SSH keys and SSH agent, and cannot ask for a password.", dispatcher.failure("sftp.home"))
    }

    @Test
    fun `a connection that does not start in time is stopped`() {
        val dispatcher = dispatcher(SftpPool(connectTime = Duration.ofSeconds(1)) { startScript("exec sleep 60") })
        assertEquals("The SFTP connection to $HOST did not start in 1 s.", dispatcher.failure("sftp.home"))
        assertTrue(processes.single().waitFor(WAIT_SECONDS, TimeUnit.SECONDS))
    }

    @Test
    fun `ssh gets the host and the port of the destination`() {
        val destinations = mapOf(
            "prod-alias" to "-s -- prod-alias sftp",
            " me@bastion " to "-s -- me@bastion sftp",
            "me@bastion:2222" to "-p 2222 -s -- me@bastion sftp",
            "me@corp.example@bastion:2222" to "-p 2222 -s -- me@corp.example@bastion sftp",
            "me@[fe80::1]:2222" to "-p 2222 -s -- me@fe80::1 sftp",
            "[::1]" to "-s -- ::1 sftp",
            "me@fe80::1" to "-s -- me@fe80::1 sftp",
            "ssh://me@bastion:2222" to "-s -- ssh://me@bastion:2222 sftp",
        )
        val options = "-o BatchMode=yes -o ServerAliveInterval=30 -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 "
        for ((sshHost, arguments) in destinations) {
            assertEquals(options + arguments, sftpArguments(sshHost).joinToString(" "), sshHost)
        }
    }

    @Test
    fun `a destination that is an option or has a bad port is refused`() {
        for (bad in listOf("-oProxyCommand=true", " -v", "me@-oProxyCommand=true", "host:", "host:0", "host:99999", "[::1", "[::1]x", "")) {
            val error = assertThrows(InvalidParamsException::class.java, { sftpArguments(bad) }, bad)
            assertTrue(error.message!!.contains("Not a valid SSH host"), bad)
        }
    }
}
