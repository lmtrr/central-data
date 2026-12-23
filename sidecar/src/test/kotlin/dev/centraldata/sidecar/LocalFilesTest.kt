package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.Transfers
import dev.centraldata.sidecar.handlers.filesOfFolder
import dev.centraldata.sidecar.handlers.registerTransfers
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

class LocalFilesTest {
    @TempDir lateinit var dir: Path
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerTransfers(it, mapper, Transfers(mapper)) }

    private fun localFiles(source: Path): JsonNode = mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(
        mapper.writeValueAsString(mapOf("id" to 1, "method" to "transfer.localFiles", "params" to mapOf("source" to "$source"))))))

    private fun write(name: String, text: String = "") {
        val file = dir.resolve(name)
        Files.createDirectories(file.parent)
        Files.writeString(file, text)
    }

    @Test
    fun `a folder gives its subfolders and files, and counts the items that are left out`() {
        write("out/b/deep/part-0", "rows")
        write("out/a.csv", "12")
        write("out/.DS_Store")
        write("out/b/.DS_Store")
        write("outside/x", "123")
        val out = dir.resolve("out")
        Files.createDirectory(out.resolve("empty"))
        Files.createSymbolicLink(out.resolve("file-link"), Path.of("../outside/x"))
        Files.createSymbolicLink(out.resolve("folder-link"), out)
        Files.createSymbolicLink(out.resolve("broken"), Path.of("missing"))
        assertEquals(0, ProcessBuilder("mkfifo", "$out/pipe").start().waitFor())

        val expected = mapOf(
            "folder" to true,
            "folders" to listOf(listOf("b"), listOf("b", "deep"), listOf("empty")),
            "files" to listOf(
                mapOf("path" to "$out/a.csv", "relativePath" to listOf("a.csv"), "size" to 2),
                mapOf("path" to "$out/b/deep/part-0", "relativePath" to listOf("b", "deep", "part-0"), "size" to 4),
                mapOf("path" to "$out/file-link", "relativePath" to listOf("file-link"), "size" to 3)),
            "skipped" to 3)
        assertEquals(mapper.readTree(mapper.writeValueAsString(expected)), localFiles(out)["result"])
    }

    @Test
    fun `a file is not a folder`() {
        write("a.csv")
        assertEquals("""{"folder":false}""", localFiles(dir.resolve("a.csv"))["result"].toString())
    }

    @Test
    fun `a folder with too many files is refused`() {
        for (name in listOf("a", "b/c", "d")) write("out/$name")
        assertEquals(3, filesOfFolder(dir.resolve("out"), maxFiles = 3).files.size)
        val error = assertThrows(RuntimeException::class.java) { filesOfFolder(dir.resolve("out"), maxFiles = 2) }
        assertEquals("The folder $dir/out has more than 2 files. Upload smaller folders.", error.message)
    }

    @Test
    fun `a subfolder that the app cannot read is an error with its path`() {
        write("out/secret/a")
        val secret = dir.resolve("out/secret")
        Files.setPosixFilePermissions(secret, emptySet())
        try {
            assertEquals("Could not list $secret: permission denied.", localFiles(dir.resolve("out")).at("/error/message").asText())
        } finally {
            Files.setPosixFilePermissions(secret, PosixFilePermissions.fromString("rwx------"))
        }
    }
}
