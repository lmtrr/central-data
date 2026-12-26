package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText

internal fun registerKafka(dispatcher: Dispatcher, mapper: ObjectMapper) {
    fun register(method: String, call: (KafkaSettings, JsonNode?) -> Any) =
        dispatcher.register(method, RpcHandler { params -> mapper.valueToTree(call(KafkaSettings.from(params), params)) })

    val registry = SchemaRegistry(mapper)
    register("kafka.topics") { settings, _ -> settings.withAdmin(::listTopics) }
    register("kafka.topic") { settings, params ->
        val topic = params.requireText("topic")
        settings.withAdmin { readTopic(it, topic) }
    }
    register("kafka.groups") { settings, params ->
        val topic = params.optionalText("topic")
        settings.withAdmin { listGroups(it, topic) }
    }
    register("kafka.group") { settings, params ->
        val groupId = params.requireText("groupId")
        settings.withAdmin { readGroup(it, groupId) }
    }
    register("kafka.messages") { settings, params ->
        val request = MessageRequest.from(params)
        val decoder = params.optionalText(REGISTRY_URL)?.let { MessageDecoder(mapper) { path -> registry.get(params, path) } }
        settings.withConsumer { readMessages(it, request, settings.connectTimeout, decoder) }
    }
    register("kafka.produce") { settings, params ->
        val message = OutgoingMessage.from(params)
        settings.withAdmin { requireTarget(it, message) }
        settings.withProducer { sendMessage(it, message) }
    }
    register("kafka.group.resetOffsets") { settings, params ->
        val request = ResetRequest.from(params)
        settings.withAdmin { resetOffsets(it, request, settings.timeout) }
    }
    register("kafka.topic.create") { settings, params ->
        val topic = newTopic(params)
        settings.withAdmin { createTopic(it, topic) }
    }
    register("kafka.topic.delete") { settings, params ->
        val topic = params.requireText("topic")
        settings.withAdmin { deleteTopic(it, topic) }
    }
    register("kafka.topic.setConfig") { settings, params ->
        val setting = TopicSetting.from(params)
        settings.withAdmin { setTopicConfig(it, setting) }
    }
    register("kafka.topic.addPartitions") { settings, params ->
        val topic = params.requireText("topic")
        val total = newTotal(params)
        settings.withAdmin { addPartitions(it, topic, total) }
    }
    register("kafka.group.delete") { settings, params ->
        val groupId = params.requireText("groupId")
        settings.withAdmin { deleteGroup(it, groupId) }
    }
    dispatcher.register("kafka.subjects", registry)
    dispatcher.register("kafka.schema", RpcHandler { params -> mapper.valueToTree(registry.schema(params)) })
}
