package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.core.JsonGenerator
import com.fasterxml.jackson.core.StreamWriteConstraints
import com.fasterxml.jackson.core.util.JsonGeneratorDelegate
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.handlers.registerHandlers
import java.io.BufferedReader
import java.io.InputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.io.BufferedOutputStream
import java.util.concurrent.Executors

/** The shell reads a maximum of 128 levels. */
private const val MAX_LEVELS = 120

/**
 * Writes a question mark for a half of a surrogate pair, for example of an emoji that a server cut.
 * The shell refuses the full message when it has such a half, and then the caller waits for nothing.
 */
private class WholeCharacters(generator: JsonGenerator) : JsonGeneratorDelegate(generator, false) {
    override fun writeFieldName(name: String) = super.writeFieldName(whole(name))

    override fun writeString(text: String?) = super.writeString(text?.let(::whole))

    private fun whole(text: String): String =
        if (text.none { it.isSurrogate() }) text else String(text.toByteArray(Charsets.UTF_8), Charsets.UTF_8)
}

class RpcOutput(output: OutputStream, private val mapper: ObjectMapper) : Notifier {
    private val out = BufferedOutputStream(output)
    private val factory = mapper.factory.copy()
        .setStreamWriteConstraints(StreamWriteConstraints.builder().maxNestingDepth(MAX_LEVELS).build())

    @Synchronized
    fun write(message: Any) {
        try {
            writeLine(message)
        } catch (e: Throwable) {
            // The new line ends the part that is already in the pipe, so the shell can ignore it.
            endLine()
            if (message !is RpcResponse) throw e
            val reason = "Cannot send the answer: ${e.message ?: e.javaClass.name}"
            writeLine(RpcResponse(id = message.id, error = RpcError(RpcErrorCodes.HANDLER_FAILURE, reason)))
        }
    }

    private fun writeLine(message: Any) {
        // Each generator owns one JSON line. The pipe stays open for later replies.
        // Without the closing brackets, the shell cannot take a part of an answer as the full answer.
        val generator = factory.createGenerator(out)
            .disable(JsonGenerator.Feature.AUTO_CLOSE_TARGET)
            .disable(JsonGenerator.Feature.AUTO_CLOSE_JSON_CONTENT)
        WholeCharacters(generator).use { mapper.writeValue(it, message) }
        endLine()
    }

    private fun endLine() {
        out.write('\n'.code)
        out.flush()
    }

    override fun notify(method: String, params: JsonNode) = write(RpcNotification(method = method, params = params))
}

fun main() {
    System.setProperty("java.net.useSystemProxies", "true")
    trustSystemCertificates()
    val mapper = sidecarMapper()
    val output = RpcOutput(System.out, mapper)
    // The output has one JSON message in each line. A library that prints a text must not break a message.
    System.setOut(System.err)
    val dispatcher = Dispatcher(mapper)
    registerHandlers(dispatcher, mapper, output)
    runSidecarLoop(System.`in`, output, dispatcher)
}

fun runSidecarLoop(input: InputStream, output: OutputStream, dispatcher: Dispatcher, mapper: ObjectMapper) =
    runSidecarLoop(input, RpcOutput(output, mapper), dispatcher)

fun runSidecarLoop(input: InputStream, output: RpcOutput, dispatcher: Dispatcher) {
    val pool = Executors.newCachedThreadPool()
    val reader = BufferedReader(InputStreamReader(input, Charsets.UTF_8))

    reader.forEachLine { line ->
        if (line.isBlank()) return@forEachLine
        pool.submit { output.write(dispatcher.dispatch(line)) }
    }
    pool.shutdown()
    pool.awaitTermination(1, java.util.concurrent.TimeUnit.MINUTES)
}
