package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.handlers.previewFormat
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.condition.DisabledOnOs
import org.junit.jupiter.api.condition.OS
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

class PreviewQueueTest {
    @Test
    @DisabledOnOs(OS.WINDOWS)
    fun `decodes one file at a time, so that parallel previews do not use all the memory`(@TempDir dir: File) {
        val pipe = dir.resolve("slow.csv")
        assertEquals(0, ProcessBuilder("mkfifo", pipe.path).start().waitFor())
        val file = dir.resolve("fast.csv").apply { writeText("a\n1\n") }

        val slow = rowsOf(pipe)
        // A pipe opens for writing only after the first preview opened it for reading.
        val writer = pipe.outputStream()
        val fast = rowsOf(file)
        writer.use {
            assertThrows(TimeoutException::class.java) { fast.get(500, TimeUnit.MILLISECONDS) }
            it.write("a\n2\n".toByteArray())
        }

        assertEquals("""[["2"]]""", slow.get(10, TimeUnit.SECONDS))
        assertEquals("""[["1"]]""", fast.get(10, TimeUnit.SECONDS))
    }

    private fun rowsOf(file: File): CompletableFuture<String> = CompletableFuture.supplyAsync {
        previewFormat(file.name).preview(file, 10, ObjectMapper())["rows"].toString()
    }
}
