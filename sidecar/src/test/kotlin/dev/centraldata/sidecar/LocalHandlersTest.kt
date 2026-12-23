package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.HdfsPreviewHandler
import dev.centraldata.sidecar.handlers.PreviewLimits
import dev.centraldata.sidecar.handlers.localFailure
import dev.centraldata.sidecar.handlers.registerLocal
import java.io.RandomAccessFile
import java.nio.file.FileSystemException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.PosixFilePermissions
import java.time.Duration
import java.util.zip.GZIPOutputStream
import org.apache.parquet.example.data.simple.SimpleGroupFactory
import org.apache.parquet.hadoop.example.ExampleParquetWriter
import org.apache.parquet.io.LocalOutputFile
import org.apache.parquet.schema.MessageTypeParser
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

private const val LARGE_FILE_BYTES = 1L shl 40
private const val LIMIT_SECONDS = 10L
private const val SMALL_LIMIT_BYTES = 1000L
private const val ROWS = 5000

class LocalHandlersTest {
    @TempDir lateinit var dir: Path
    private val mapper = ObjectMapper().registerKotlinModule()
    private var limits = PreviewLimits(time = Duration.ofSeconds(LIMIT_SECONDS))
    private val local by lazy { Dispatcher(mapper).also { registerLocal(it, mapper, home = dir, limits = limits) } }

    private fun call(method: String, vararg params: Pair<String, Any>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(local.dispatch(mapper.writeValueAsString(
            mapOf("id" to 1, "method" to method, "params" to params.toMap())))))

    private fun result(method: String, vararg params: Pair<String, Any>): JsonNode =
        call(method, *params).let { it.get("result") ?: error(it.toString()) }

    private fun failure(method: String, vararg params: Pair<String, Any>): String =
        call(method, *params).at("/error/message").asText()

    private fun path(name: String): String = dir.resolve(name).toString()

    private fun write(name: String, text: String): Path = Files.writeString(dir.resolve(name), text)

    private fun setMode(file: Path, mode: String) {
        Files.setPosixFilePermissions(file, PosixFilePermissions.fromString(mode))
    }

    private fun makeFifo(name: String) = assertEquals(0, ProcessBuilder("mkfifo", path(name)).start().waitFor())

    private fun list(folder: Path = dir): List<String> = result("local.list", "path" to folder.toString())
        .map { "${it["pathSuffix"].asText()} ${it["type"].asText()} ${it["link"].asBoolean()}" }

    @Test
    fun `home gives the start folder or the home folder of the user`() {
        Files.createDirectory(dir.resolve("data"))
        for (folder in listOf("", "~", "~/")) assertEquals("$dir", result("local.home", "folder" to folder)["path"].asText())
        assertEquals("$dir", result("local.home")["path"].asText())
        for (folder in listOf("~/data", path("data"))) {
            assertEquals(path("data"), result("local.home", "folder" to folder)["path"].asText())
        }
    }

    @Test
    fun `home refuses a start folder that is not an existing folder`() {
        write("file", "x")
        assertEquals("Could not open ${path("no")}: no such file or folder.", failure("local.home", "folder" to "~/no"))
        assertEquals("The start folder ${path("file")} is not a folder.", failure("local.home", "folder" to "~/file"))
        assertEquals("The start folder must start with / or ~/", failure("local.home", "folder" to "data"))
    }

    @Test
    fun `list gives folders first and shows the target of a link`() {
        Files.createDirectory(dir.resolve("Folder"))
        val file = write("b.txt", "12345")
        setMode(file, "rwxr-x---")
        write(".hidden", "")
        makeFifo("pipe")
        Files.createSymbolicLink(dir.resolve("a-link"), Path.of("Folder"))
        Files.createSymbolicLink(dir.resolve("c-link"), Path.of("b.txt"))
        Files.createSymbolicLink(dir.resolve("broken"), Path.of("missing"))

        assertEquals(
            listOf("a-link DIRECTORY true", "Folder DIRECTORY false", ".hidden FILE false", "b.txt FILE false",
                "broken OTHER true", "c-link FILE true", "pipe OTHER false"),
            list())
        val items = result("local.list", "path" to "$dir/")
        assertEquals(5, items[5]["length"].asInt())
        val expected = mapOf(
            "pathSuffix" to "b.txt", "path" to "$file", "type" to "FILE", "link" to false, "length" to 5,
            "owner" to Files.getOwner(file).name, "group" to Files.getAttribute(file, "posix:group").toString(),
            "permission" to "750", "modificationTime" to Files.getLastModifiedTime(file).toMillis())
        assertEquals(mapper.readTree(mapper.writeValueAsString(expected)), items[3])
    }

    @Test
    fun `list shows an item that it cannot read`() {
        val folder = Files.createDirectory(dir.resolve("folder"))
        write("folder/file", "x")
        // The names are readable, but the attributes of the items are not.
        setMode(folder, "r--------")
        try {
            assertEquals(listOf("file OTHER false"), list(folder))
        } finally {
            setMode(folder, "rwx------")
        }
    }

    @Test
    fun `the content of an item that is not a regular file is refused`() {
        makeFifo("pipe.csv")
        Files.createSymbolicLink(dir.resolve("link.csv"), Path.of("pipe.csv"))
        Files.createDirectory(dir.resolve("folder.csv"))
        for (method in listOf("local.read", "local.preview")) {
            for (name in listOf("pipe.csv", "link.csv")) {
                assertEquals("${path(name)} is not a regular file.", failure(method, "path" to path(name)))
            }
            assertEquals("${path("folder.csv")} is a folder and not a file.", failure(method, "path" to path("folder.csv")))
        }
    }

    @Test
    fun `read gives a part of a text file and the start of a gzip file`() {
        write("t.txt", "xcaf\u00e9")
        val chunk = result("local.read", "path" to path("t.txt"), "offset" to 1, "length" to 4)
        assertEquals(mapper.readTree("""{"offset":1,"bytes":3,"binary":false,"text":"caf"}"""), chunk)

        GZIPOutputStream(Files.newOutputStream(dir.resolve("t.gz"))).use { it.write("hello".toByteArray()) }
        val text = result("local.read", "path" to path("t.gz"), "gzip" to true)
        assertEquals("hello", text["text"].asText())
    }

    @Test
    fun `preview reads the rows of a file of 1 TB without a copy`() {
        // The end of the file is a hole that uses no disk space. A copy would not end before the time limit.
        val file = write("t.csv", "id,name\n" + "1,a\n".repeat(10_000))
        RandomAccessFile(file.toFile(), "rw").use { it.setLength(LARGE_FILE_BYTES) }
        val rows = result("local.preview", "path" to "$file", "limit" to 2)["rows"]
        assertEquals("""[["1","a"],["1","a"]]""", rows.toString())
    }

    private fun writeParquet(rowGroupBytes: Long): Path {
        val type = MessageTypeParser.parseMessageType("message m { required int32 id; }")
        val file = dir.resolve("t.parquet")
        ExampleParquetWriter.builder(LocalOutputFile(file)).withType(type).withRowGroupSize(rowGroupBytes).build().use { writer ->
            repeat(ROWS) { writer.write(SimpleGroupFactory(type).newGroup().append("id", it)) }
        }
        return file
    }

    @Test
    fun `preview of a parquet file above the size limit reads only the first row group`() {
        limits = limits.copy(fileBytes = SMALL_LIMIT_BYTES)
        val preview = result("local.preview", "path" to "${writeParquet(SMALL_LIMIT_BYTES)}", "limit" to ROWS)
        assertTrue(preview["rows"].size() in 1 until ROWS, "${preview["rows"].size()} rows")
        assertEquals("The app shows only the rows of the first row group. Open the file in a different app to see all rows.",
            preview["note"]?.asText())
    }

    @Test
    fun `preview of a parquet file with a first row group above the limit gives only the columns`() {
        limits = limits.copy(fileBytes = SMALL_LIMIT_BYTES, rowGroupBytes = SMALL_LIMIT_BYTES)
        val preview = result("local.preview", "path" to "${writeParquet(HdfsPreviewHandler.BYTES_PER_MB)}")
        assertEquals("""[{"name":"id","type":"int"}]""", preview["schema"].toString())
        assertEquals(0, preview["rows"].size())
        assertEquals("The first row group has 1 MB. The app shows only the columns. " +
            "Open the file in a different app to see its rows.", preview["note"]?.asText())
    }

    @Test
    fun `preview of an ORC file above the size limit is refused`() {
        limits = limits.copy(fileBytes = HdfsPreviewHandler.BYTES_PER_MB)
        val file = write("t.orc", "")
        RandomAccessFile(file.toFile(), "rw").use { it.setLength(HdfsPreviewHandler.BYTES_PER_MB + 1) }
        assertEquals("The file is larger than 1 MB. Open it in a different app to see its content.",
            failure("local.preview", "path" to "$file"))
    }

    @Test
    fun `an error has the path and the reason`() {
        val secret = write("secret.csv", "x")
        setMode(secret, "---------")
        for (method in listOf("local.read", "local.preview")) {
            assertEquals("Could not read ${path("no.csv")}: no such file or folder.", failure(method, "path" to path("no.csv")))
            assertEquals("Could not read $secret: permission denied.", failure(method, "path" to "$secret"))
        }
        assertEquals("Could not list ${path("no")}: no such file or folder.", failure("local.list", "path" to path("no")))
        val file = write("file.csv", "x")
        assertEquals("Could not list $file: it is not a folder.", failure("local.list", "path" to "$file"))
        assertEquals("path must start with /", failure("local.list", "path" to "folder"))
    }

    @Test
    fun `a refusal of the macOS privacy protection tells where to allow the access`() {
        val message = localFailure("list", "/Users/me/Desktop",
            FileSystemException("/Users/me/Desktop", null, "Operation not permitted")).message.orEmpty()
        assertTrue(message.startsWith("Could not list /Users/me/Desktop: macOS refused the access."), message)
        assertTrue(message.contains("System Settings > Privacy & Security > Files and Folders"), message)
    }
}
