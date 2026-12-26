package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper

fun interface RpcHandler {
    fun handle(params: JsonNode?): JsonNode
}

class Dispatcher(private val mapper: ObjectMapper) {
    private val handlers = mutableMapOf<String, RpcHandler>()

    fun register(method: String, handler: RpcHandler) {
        handlers[method] = handler
    }

    fun dispatch(line: String): RpcResponse {
        val request = try {
            mapper.readTree(line)
        } catch (e: Exception) {
            return RpcResponse(id = requestId(line), error = RpcError(RpcErrorCodes.PARSE_ERROR, "Cannot read the request: ${e.message}"))
        }
        val id = request.get("id")
        val method = request.get("method")?.takeIf { it.isTextual }?.asText()
            ?: return RpcResponse(id = id, error = RpcError(RpcErrorCodes.METHOD_NOT_FOUND, "Method not found"))
        val handler = handlers[method]
            ?: return RpcResponse(id = id, error = RpcError(RpcErrorCodes.METHOD_NOT_FOUND, "Method not found: $method"))
        return invoke(handler, id, request.get("params"))
    }

    /** The caller waits for an answer with this id. It comes before the part that the parser refuses. */
    private fun requestId(line: String): JsonNode? = runCatching {
        mapper.factory.createParser(line).use { parser ->
            parser.nextToken()
            while (parser.nextFieldName() != null) {
                val isId = parser.currentName() == "id"
                parser.nextToken()
                if (isId) return mapper.readTree(parser)
                parser.skipChildren()
            }
            null
        }
    }.getOrNull()

    private fun invoke(handler: RpcHandler, id: JsonNode?, params: JsonNode?): RpcResponse {
        return try {
            RpcResponse(id = id, result = handler.handle(params))
        } catch (e: InvalidParamsException) {
            RpcResponse(id = id, error = RpcError(RpcErrorCodes.INVALID_PARAMS, e.message ?: "Invalid params"))
        } catch (e: NotImplementedException) {
            RpcResponse(id = id, error = RpcError(RpcErrorCodes.NOT_IMPLEMENTED, e.message ?: "Not implemented"))
        } catch (e: RpcException) {
            RpcResponse(id = id, error = RpcError(e.code, e.message ?: "Error"))
        } catch (e: Throwable) {
            // An Error without a response makes the caller wait until its timeout.
            RpcResponse(id = id, error = RpcError(RpcErrorCodes.HANDLER_FAILURE, e.message ?: e.javaClass.name))
        }
    }
}

class InvalidParamsException(message: String) : Exception(message)
class NotImplementedException(message: String) : Exception(message)
class RpcException(val code: Int, message: String) : Exception(message)
