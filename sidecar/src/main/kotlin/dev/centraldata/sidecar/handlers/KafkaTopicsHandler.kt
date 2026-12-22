package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import org.apache.kafka.clients.admin.AdminClient
import org.apache.kafka.clients.admin.AdminClientConfig
import java.util.Properties
import java.util.concurrent.TimeUnit

internal fun registerKafka(dispatcher: Dispatcher, mapper: ObjectMapper) {
    dispatcher.register("kafka.topics", KafkaTopicsHandler(mapper))
}

class KafkaTopicsHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        val bootstrap = params.requireText("bootstrapServers")
        val props = Properties()
        props[AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG] = bootstrap
        AdminClient.create(props).use { admin ->
            val names = admin.listTopics().names().get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            val descriptions = admin.describeTopics(names).allTopicNames()
                .get(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            val topics = descriptions.values.sortedBy { it.name() }.map { desc ->
                mapOf("name" to desc.name(), "partitions" to desc.partitions().size)
            }
            return mapper.valueToTree(topics)
        }
    }

    companion object {
        const val REQUEST_TIMEOUT_SECONDS = 30L
    }
}
