package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.JsonNodeFactory
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.RpcHandler

class PingHandler : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode =
        ObjectNode(JsonNodeFactory.instance)
            .put("version", SIDECAR_VERSION)
            .put("javaVersion", System.getProperty("java.version"))

    companion object {
        const val SIDECAR_VERSION = "0.1.0"
    }
}
