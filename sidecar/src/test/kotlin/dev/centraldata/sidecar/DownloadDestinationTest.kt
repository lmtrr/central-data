package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.LocalDestination
import dev.centraldata.sidecar.handlers.PartialFolders
import dev.centraldata.sidecar.handlers.Transfers
import dev.centraldata.sidecar.handlers.downloadDestination
import dev.centraldata.sidecar.handlers.registerTransfers
import java.io.IOException
import java.nio.file.FileSystemException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import java.util.concurrent.Callable
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

private const val PARALLEL_FILES = 4
private const val ROUNDS = 200
private const val COMPOSED = "caf\u00e9"
private const val DECOMPOSED = "cafe\u0301"

class DownloadDestinationTest {
    @TempDir lateinit var dir: Path
    private val mapper = ObjectMapper().registerKotlinModule()
    private val folder by lazy { dir.resolve("out") }

    private fun destination(vararg names: String, folder: String = this.folder.toString()): Path =
        downloadDestination(mapper.valueToTree(mapOf("folder" to folder, "relativePath" to names))).path

    private fun failure(vararg names: String, folder: String = this.folder.toString()): String? =
        assertThrows(Exception::class.java) { destination(*names, folder = folder) }.message

    private fun files(root: Path = dir): Set<String> =
        root.toFile().walk().drop(1).map { it.relativeTo(root.toFile()).path }.toSet()

    private fun createFolder(folder: String): JsonNode = createFolders(mapOf("folder" to folder))

    private fun createFolders(params: Map<String, Any>): JsonNode {
        val dispatcher = Dispatcher(mapper).also { registerTransfers(it, mapper, Transfers(mapper)) }
        val request = mapOf("id" to 1, "method" to "transfer.createFolder", "params" to params)
        return mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(request))))
    }

    @Test
    fun `the missing folders of a relative path are made`() {
        assertEquals(folder.resolve("year=2024/day=1/part-0"), destination("year=2024", "day=1", "part-0"))
        assertEquals(folder.resolve("year=2024/part-1"), destination("year=2024", "part-1"))
        assertEquals(setOf("out", "out/year=2024", "out/year=2024/day=1"), files())
    }

    @Test
    fun `parallel files can make the same missing folders`() {
        val threads = Executors.newFixedThreadPool(PARALLEL_FILES)
        try {
            repeat(ROUNDS) { round ->
                val start = CyclicBarrier(PARALLEL_FILES)
                val files = List(PARALLEL_FILES) { "part-$it" }
                val saved = threads.invokeAll(files.map { name ->
                    Callable {
                        start.await()
                        destination("round=$round", COMPOSED, name)
                    }
                }).map { it.get() }
                assertEquals(files.map { folder.resolve("round=$round/$COMPOSED/$it") }, saved)
            }
        } finally {
            threads.shutdownNow()
        }
    }

    /** True when [other] finds the item [name], and the file system keeps [name] as it is. */
    private fun ignoresDifference(name: String, other: String): Boolean {
        val probe = Files.createDirectory(dir.resolve("probe"))
        Files.createDirectory(probe.resolve(name))
        val keepsName = Files.list(probe).use { items -> items.anyMatch { it.fileName.toString() == name } }
        return keepsName && Files.exists(probe.resolve(other))
    }

    @Test
    fun `remote folders with names that differ only in case do not become one folder`() {
        assumeTrue(ignoresDifference("Data", "data"))
        destination("Data", "x")
        assertEquals("$folder/Data and $folder/data are the same folder on this disk.", failure("data", "y"))
        assertEquals(folder.resolve("Data/y"), destination("Data", "y"))
    }

    @Test
    fun `remote folders with names that differ only in the form of an accent do not become one folder`() {
        assumeTrue(ignoresDifference(COMPOSED, DECOMPOSED))
        destination(COMPOSED, "x")
        assertEquals("$folder/$COMPOSED and $folder/$DECOMPOSED are the same folder on this disk.", failure(DECOMPOSED, "y"))
    }

    // HFS+ stores the decomposed form of each name.
    @Test
    fun `a remote folder with an accent does not conflict with itself`() {
        for ((parent, name) in listOf("1" to COMPOSED, "2" to DECOMPOSED)) {
            for (file in listOf("a", "b")) {
                assertEquals(folder.resolve("$parent/$name/$file"), destination(parent, name, file))
            }
        }
    }

    @Test
    fun `a remote name that is not a file name is refused and makes no folder`() {
        for (name in listOf("", ".", "..", "/", "a/b", "../x", "a\u0000b")) {
            assertEquals("\"$name\" is not a valid file name on this Mac.", failure("sub", name))
            assertEquals("\"$name\" is not a valid file name on this Mac.", failure(name, "x"))
        }
        assertEquals("Missing or invalid param: relativePath", failure())
        assertEquals(emptySet<String>(), files())
    }

    @Test
    fun `an existing file is not replaced`() {
        val file = Files.writeString(destination("a.csv"), "first")
        assertEquals("$file already exists.", failure("a.csv"))
        Files.createSymbolicLink(folder.resolve("broken"), Path.of("missing"))
        assertEquals("$folder/broken already exists.", failure("broken"))
        assertEquals("$file is not a folder.", failure("a.csv", "b"))
        assertEquals("first", Files.readString(file))
    }

    @Test
    fun `a new file does not replace a different file on a disk without hard links`() {
        val file = destination("a.csv")
        fun save(text: String) = LocalDestination(file, isNew = true) { _, _ -> throw FileSystemException("Operation not supported") }
            .save { Files.writeString(it, text) }

        assertEquals(5L, save("first"))
        val failure = assertThrows(RuntimeException::class.java) { save("second") }
        assertEquals("$file already exists.", failure.message)
        assertEquals("first", Files.readString(file))
        assertEquals(setOf("a.csv"), files(folder))
    }

    @Test
    fun `a download that runs again replaces its own file`() {
        val target = LocalDestination(destination("a.csv"), isNew = true)
        for (text in listOf("first", "second")) target.save { Files.writeString(it, text) }
        assertEquals("second", Files.readString(target.path))
    }

    @Test
    fun `a replaced file keeps its permission`() {
        val file = Files.writeString(dir.resolve("a.csv"), "first")
        val private = PosixFilePermissions.fromString("rw-------")
        Files.setPosixFilePermissions(file, private)
        LocalDestination(file).save { Files.writeString(it, "second") }
        assertEquals("second", Files.readString(file))
        assertEquals(private, Files.getPosixFilePermissions(file))
    }

    @Test
    fun `a stop deletes the folders of downloads that are not complete`() {
        val partial = PartialFolders()
        Files.writeString(partial.create(dir).resolve("a.csv"), "half")
        partial.deleteAll()
        assertThrows(IOException::class.java) { partial.create(dir) }
        assertEquals(emptySet<String>(), files())
    }

    @Test
    fun `a local link does not lead out of the folder`() {
        val outside = Files.createDirectory(dir.resolve("outside"))
        Files.createSymbolicLink(Files.createDirectory(folder).resolve("link"), outside)
        assertEquals("$folder/link is not a folder.", failure("link", "sub", "a"))
        assertEquals(emptySet<String>(), files(outside))
    }

    @Test
    fun `the folder must be an absolute path in an existing folder`() {
        for (path in listOf("out", "$dir/..", "$dir/a/../b", "/")) {
            assertEquals("The folder is not valid: $path", failure("a", folder = path))
        }
        assertEquals("The destination folder does not exist: $dir/no", failure("a", folder = "$dir/no/out"))
        assertEquals(emptySet<String>(), files())
    }

    @Test
    fun `createFolder makes a new folder and refuses an existing item`() {
        assertTrue(createFolder(folder.toString()).has("result"))
        assertTrue(Files.isDirectory(folder))
        assertEquals("$folder already exists.", createFolder(folder.toString()).at("/error/message").asText())
        assertEquals("The folder is not valid: $dir/..", createFolder("$dir/..").at("/error/message").asText())
    }

    @Test
    fun `createFolder makes all folders or none of them`() {
        val taken = Files.createDirectory(dir.resolve("taken"))
        val answer = createFolders(mapOf("folders" to listOf("$dir/a", "$taken", "$dir/b")))
        assertEquals("$taken already exists.", answer.at("/error/message").asText())
        assertEquals(setOf("taken"), files())
        assertTrue(createFolders(mapOf("folders" to listOf("$dir/a", "$dir/b"))).has("result"))
        assertEquals(setOf("a", "b", "taken"), files())
    }
}
