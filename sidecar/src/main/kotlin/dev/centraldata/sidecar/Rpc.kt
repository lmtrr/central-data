package dev.centraldata.sidecar

import com.fasterxml.jackson.annotation.JsonInclude
import com.fasterxml.jackson.databind.JsonNode

object RpcErrorCodes {
    const val PARSE_ERROR = -32700
    const val METHOD_NOT_FOUND = -32601
    const val INVALID_PARAMS = -32602
    const val HANDLER_FAILURE = -32000
    const val NOT_IMPLEMENTED = -32001
    const val YARN_LOGS_UNAVAILABLE = -32010
    const val TRANSFER_STOPPED = -32011
}

data class RpcError(val code: Int, val message: String)

data class RpcResponse(
    val jsonrpc: String = "2.0",
    val id: JsonNode?,
    @get:JsonInclude(JsonInclude.Include.NON_NULL) val result: JsonNode? = null,
    @get:JsonInclude(JsonInclude.Include.NON_NULL) val error: RpcError? = null
)

data class RpcNotification(val jsonrpc: String = "2.0", val method: String, val params: JsonNode)

fun interface Notifier {
    fun notify(method: String, params: JsonNode)
}
