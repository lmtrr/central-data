package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList

class EmrHandlersTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val targets = CopyOnWriteArrayList<String>()
    private val bodies = CopyOnWriteArrayList<JsonNode>()
    private var server: HttpServer? = null

    @AfterEach
    fun stop() {
        server?.stop(0)
    }

    private fun serve(answer: (action: String) -> Pair<Int, String>) {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                val target = exchange.requestHeaders.getFirst("X-Amz-Target")
                targets += target
                bodies.add(mapper.readTree(exchange.requestBody))
                val (status, text) = answer(target.substringAfter('.'))
                exchange.sendResponseHeaders(status, text.toByteArray().size.toLong())
                exchange.use { it.responseBody.write(text.toByteArray()) }
            }
            start()
        }
    }

    private fun call(method: String, vararg extra: Pair<String, Any>): JsonNode {
        val params = mapOf("region" to "us-east-1", "endpoint" to "http://127.0.0.1:${server?.address?.port}",
            "username" to "AKIDTEST", "password" to "very-secret-value", "clusterId" to "j-1") + extra
        val request = mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params)
        return mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(request))))
    }

    @Test
    fun `the states and the marker go to the server, and the next marker comes back`() {
        serve {
            200 to """{"Clusters":[{"Id":"j-1","Name":"etl","NormalizedInstanceHours":8,"Status":{"State":"TERMINATED",
                "StateChangeReason":{"Code":"USER_REQUEST","Message":"Terminated by user request"},
                "Timeline":{"CreationDateTime":1767225600,"EndDateTime":1767229200}}}],"Marker":"page-3"}"""
        }
        val result = call("emr.clusters", "states" to listOf("TERMINATED"), "marker" to "page-2")["result"]
        assertEquals(listOf("ElasticMapReduce.ListClusters"), targets)
        assertEquals("""{"ClusterStates":["TERMINATED"],"Marker":"page-2"}""", bodies.single().toString())
        assertEquals(mapper.readTree("""{"clusters":[{"id":"j-1","name":"etl","state":"TERMINATED",
            "stateReason":"Terminated by user request","createdAt":"2026-01-01T00:00:00Z","readyAt":null,
            "endedAt":"2026-01-01T01:00:00Z","normalizedInstanceHours":8}],"marker":"page-3"}"""), result)
    }

    @Test
    fun `a cluster has its applications, its log URI and its tags`() {
        serve {
            200 to """{"Cluster":{"Id":"j-1","Name":"etl","ReleaseLabel":"emr-7.1.0","LogUri":"s3n://logs/emr/",
                "Applications":[{"Name":"Spark","Version":"3.5.0"}],"Tags":[{"Key":"env","Value":"prod"}],
                "Ec2InstanceAttributes":{"Ec2SubnetId":"subnet-1","IamInstanceProfile":"EMR_EC2"},
                "Status":{"State":"WAITING","StateChangeReason":{"Message":"Cluster ready"}}}}"""
        }
        val cluster = call("emr.cluster")["result"]
        assertEquals("""[{"name":"Spark","version":"3.5.0"}]""", cluster["applications"].toString())
        assertEquals("""[{"key":"env","value":"prod"}]""", cluster["tags"].toString())
        assertEquals(listOf("emr-7.1.0", "s3n://logs/emr/", "subnet-1", "EMR_EC2", "WAITING", "Cluster ready"),
            listOf("releaseLabel", "logUri", "subnetId", "instanceProfile", "state", "stateReason").map { cluster[it].asText() })
    }

    @Test
    fun `a failed step has its arguments and the reason of the failure`() {
        serve {
            200 to """{"Steps":[{"Id":"s-1","Name":"load","ActionOnFailure":"CONTINUE",
                "Config":{"Jar":"command-runner.jar","Args":["spark-submit","etl.py"]},
                "Status":{"State":"FAILED","FailureDetails":{"Reason":"Unknown Error.","Message":"Exit code 1","LogFile":"s3://logs/stderr.gz"}}}],
                "Marker":"next"}"""
        }
        val result = call("emr.steps", "marker" to "first")["result"]
        assertEquals("""{"ClusterId":"j-1","Marker":"first"}""", bodies.single().toString())
        assertEquals("next", result["marker"].asText())
        val step = result["steps"].single()
        assertEquals("""["spark-submit","etl.py"]""", step["args"].toString())
        assertEquals(listOf("Unknown Error.", "Exit code 1", "s3://logs/stderr.gz"),
            listOf("failureReason", "failureMessage", "failureLogFile").map { step[it].asText() })
    }

    @Test
    fun `instance groups and instance fleets have the same form`() {
        var collection = "INSTANCE_GROUP"
        serve { action ->
            200 to when (action) {
                "DescribeCluster" -> """{"Cluster":{"Id":"j-1","InstanceCollectionType":"$collection"}}"""
                "ListInstanceGroups" -> """{"InstanceGroups":[{"Id":"ig-1","Name":"core","InstanceGroupType":"CORE","Market":"SPOT",
                    "InstanceType":"m5.xlarge","RequestedInstanceCount":3,"RunningInstanceCount":2,"Status":{"State":"RESIZING"}}]}"""
                else -> """{"InstanceFleets":[{"Id":"if-1","Name":"core","InstanceFleetType":"CORE","TargetOnDemandCapacity":1,
                    "TargetSpotCapacity":4,"ProvisionedOnDemandCapacity":1,"ProvisionedSpotCapacity":2,"Status":{"State":"RUNNING"},
                    "InstanceTypeSpecifications":[{"InstanceType":"m5.xlarge"},{"InstanceType":"r5.xlarge"}]}]}"""
            }
        }
        assertEquals(mapper.readTree("""[{"id":"ig-1","name":"core","role":"CORE","market":"SPOT","instanceTypes":["m5.xlarge"],
            "requested":3,"running":2,"state":"RESIZING"}]"""), call("emr.instances")["result"])

        collection = "INSTANCE_FLEET"
        assertEquals(mapper.readTree("""[{"id":"if-1","name":"core","role":"CORE","market":"ON_DEMAND, SPOT",
            "instanceTypes":["m5.xlarge","r5.xlarge"],"requested":5,"running":3,"state":"RUNNING"}]"""), call("emr.instances")["result"])
        assertEquals(listOf("DescribeCluster", "ListInstanceGroups", "DescribeCluster", "ListInstanceFleets"),
            targets.map { it.substringAfter('.') })
    }

    @Test
    fun `a failure shows the AWS code and message without the secret key`() {
        serve { 400 to """{"__type":"AccessDeniedException","Message":"No access to elasticmapreduce:ListClusters"}""" }
        val answer = call("emr.clusters")
        assertEquals("AccessDeniedException: No access to elasticmapreduce:ListClusters", answer["error"]["message"].asText())
        assertFalse(answer.toString().contains("very-secret-value"))
    }

    @Test
    fun `the system setting selects the proxy for the AWS host of EMR`() {
        val asked = CopyOnWriteArrayList<URI>()
        val previous = ProxySelector.getDefault()
        ProxySelector.setDefault(object : ProxySelector() {
            override fun select(uri: URI): List<Proxy> {
                // Java also asks for a proxy for each plain socket.
                if (uri.scheme == "socket") return listOf(Proxy.NO_PROXY)
                asked += uri
                return listOf(Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", 1)))
            }

            override fun connectFailed(uri: URI, address: SocketAddress, e: IOException) = Unit
        })
        try {
            val message = call("emr.clusters", "endpoint" to "", "proxy" to mapOf("mode" to "system"))["error"]["message"].asText()
            assertTrue(message.startsWith("The EMR request failed: "), message)
            assertEquals(listOf(URI("https://elasticmapreduce.us-east-1.amazonaws.com")), asked)
        } finally {
            ProxySelector.setDefault(previous)
        }
    }
}
