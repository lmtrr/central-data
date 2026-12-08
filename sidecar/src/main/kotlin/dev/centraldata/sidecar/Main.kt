package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.registerHandlers
import java.io.BufferedReader
import java.io.InputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.io.PrintStream
import java.util.concurrent.Executors

fun main() {
    System.setProperty("java.net.useSystemProxies", "true")
    val mapper = ObjectMapper().registerKotlinModule()
    val dispatcher = Dispatcher(mapper)
    registerHandlers(dispatcher, mapper)
    runSidecarLoop(System.`in`, System.out, dispatcher, mapper)
}

fun runSidecarLoop(input: InputStream, output: OutputStream, dispatcher: Dispatcher, mapper: ObjectMapper) {
    val out = PrintStream(output, true, Charsets.UTF_8)
    val pool = Executors.newCachedThreadPool()
    val reader = BufferedReader(InputStreamReader(input, Charsets.UTF_8))

    reader.forEachLine { line ->
        if (line.isBlank()) return@forEachLine
        pool.submit {
            val response = dispatcher.dispatch(line)
            synchronized(out) {
                out.println(mapper.writeValueAsString(response))
                out.flush()
            }
        }
    }
    pool.shutdown()
    pool.awaitTermination(1, java.util.concurrent.TimeUnit.MINUTES)
}
