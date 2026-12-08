package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress

class S3ListHandlerTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private var server: HttpServer? = null

    @AfterEach
    fun stop() {
        server?.stop(0)
        System.clearProperty("aws.accessKeyId")
        System.clearProperty("aws.secretAccessKey")
    }

    @Test
    fun `a custom endpoint is addressed in path style`() {
        var requestedPath = ""
        val listing = """<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>my-bucket</Name><KeyCount>1</KeyCount>
<MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>
<Contents><Key>a.txt</Key><LastModified>2024-01-01T00:00:00.000Z</LastModified><Size>3</Size></Contents>
</ListBucketResult>"""
        val s = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        s.createContext("/") { exchange ->
            requestedPath = exchange.requestURI.rawPath
            val bytes = listing.toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/xml")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
            exchange.close()
        }
        s.start()
        server = s
        System.setProperty("aws.accessKeyId", "test")
        System.setProperty("aws.secretAccessKey", "test")
        val response = mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(
            mapper.writeValueAsString(mapOf(
                "jsonrpc" to "2.0", "id" to 1, "method" to "s3.list",
                "params" to mapOf(
                    "bucket" to "my-bucket", "region" to "us-east-1",
                    "endpoint" to "http://localhost:${s.address.port}"))))))
        assertEquals("/my-bucket", requestedPath, response.toString())
        assertEquals("a.txt", response.get("result")[0].get("key").asText())
    }
}
