package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.Transfers
import dev.centraldata.sidecar.handlers.downloadDestination
import dev.centraldata.sidecar.handlers.registerTransfers
import java.nio.file.Files
import java.nio.file.Path
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

class DownloadDestinationTest {
    @TempDir lateinit var dir: Path
    private val mapper = ObjectMapper().registerKotlinModule()
    private val folder by lazy { dir.resolve("out") }

    private fun destination(vararg names: String, folder: String = this.folder.toString()): Path =
        downloadDestination(mapper.valueToTree(mapOf("folder" to folder, "relativePath" to names)))

    private fun failure(vararg names: String, folder: String = this.folder.toString()): String? =
        assertThrows(Exception::class.java) { destination(*names, folder = folder) }.message

    private fun files(root: Path = dir): Set<String> =
        root.toFile().walk().drop(1).map { it.relativeTo(root.toFile()).path }.toSet()

    private fun createFolder(folder: String): JsonNode {
        val dispatcher = Dispatcher(mapper).also { registerTransfers(it, mapper, Transfers(mapper)) }
        val request = mapOf("id" to 1, "method" to "transfer.createFolder", "params" to mapOf("folder" to folder))
        return mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(request))))
    }

    @Test
    fun `the missing folders of a relative path are made`() {
        assertEquals(folder.resolve("year=2024/day=1/part-0"), destination("year=2024", "day=1", "part-0"))
        assertEquals(folder.resolve("year=2024/part-1"), destination("year=2024", "part-1"))
        assertEquals(setOf("out", "out/year=2024", "out/year=2024/day=1"), files())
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
}
