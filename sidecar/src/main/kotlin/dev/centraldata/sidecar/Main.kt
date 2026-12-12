package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.registerHandlers
import java.io.BufferedReader
import java.io.InputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.io.PrintStream
import java.util.concurrent.Executors

class RpcOutput(output: OutputStream, private val mapper: ObjectMapper) : Notifier {
    private val out = PrintStream(output, true, Charsets.UTF_8)

    @Synchronized
    fun write(message: Any) {
        out.println(mapper.writeValueAsString(message))
        out.flush()
    }

    override fun notify(method: String, params: JsonNode) = write(RpcNotification(method = method, params = params))
}

fun main() {
    System.setProperty("java.net.useSystemProxies", "true")
    val mapper = ObjectMapper().registerKotlinModule()
    val output = RpcOutput(System.out, mapper)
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
