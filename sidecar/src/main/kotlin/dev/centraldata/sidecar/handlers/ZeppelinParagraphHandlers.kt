package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.model.ZeppelinParagraph
import dev.centraldata.sidecar.requireText
import dev.centraldata.sidecar.requireNode

class ZeppelinParagraphAddHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = mapper.paragraphBody(params)
        params.get("index")?.takeIf { it.isNumber || it.isTextual }
            ?.let { body.put("index", it.asInt()) }
        params.get("config")?.takeIf { it.isObject }?.let { body.set<JsonNode>("config", it) }
        return unwrap("POST", params, "/notebook/${params.requireText("noteId")}/paragraph", body)
    }
}

class ZeppelinParagraphUpdateHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val id = params.requireText("paragraphId")
        val path = "/notebook/${params.requireText("noteId")}/paragraph/$id"
        val body = mapper.paragraphBody(params)
        val expected = params.get("expected") ?: return unwrap("PUT", params, path, body)
        require(expected.path("title").isTextual && expected.path("text").isTextual)
        // Zeppelin does not offer an atomic conditional update. Check the last known copy before PUT.
        val current = unwrap("GET", params, path)
        require(current.path("id").asText() == id) { "The server returned another paragraph." }
        val remote = mapper.createObjectNode().put("id", id)
        for (field in listOf("title", "text")) {
            val value = current.get(field)
            require(value == null || value.isNull || value.isTextual) { "Invalid paragraph $field" }
            remote.put(field, value?.asText("").orEmpty())
        }
        val reply = mapper.createObjectNode()
        if (remote["title"] == body["title"] && remote["text"] == body["text"]) return reply.put("saved", true)
        if (remote["title"] != expected["title"] || remote["text"] != expected["text"]) {
            return reply.put("saved", false).set("conflict", remote)
        }
        unwrap("PUT", params, path, body)
        return reply.put("saved", true)
    }
}

class ZeppelinParagraphDeleteHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("DELETE", params,
            "/notebook/${params.requireText("noteId")}/paragraph/${params.requireText("paragraphId")}")
    }
}

class ZeppelinParagraphMoveHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val index = params.get("index")?.takeIf { it.isIntegralNumber || it.isTextual }?.asText()?.toIntOrNull()
            ?: throw InvalidParamsException("Missing or invalid param: index")
        return unwrap("POST", params,
            "/notebook/${params.requireText("noteId")}/paragraph/" +
                "${params.requireText("paragraphId")}/move/$index")
    }
}

class ZeppelinParagraphRunHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val formValues = params.get("params")
        if (formValues != null && !formValues.isObject) throw InvalidParamsException("Missing or invalid param: params")
        // Without a body, Zeppelin keeps the saved form values.
        val body = formValues?.let { mapper.createObjectNode().set<JsonNode>("params", it) }
        return unwrap("POST", params,
            "/notebook/job/${params.requireText("noteId")}/${params.requireText("paragraphId")}", body)
    }
}

class ZeppelinParagraphCancelHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("DELETE", params,
            "/notebook/job/${params.requireText("noteId")}/${params.requireText("paragraphId")}")
    }
}

class ZeppelinParagraphGetHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = unwrap("GET", params,
            "/notebook/${params.requireText("noteId")}/paragraph/${params.requireText("paragraphId")}")
        return mapper.valueToTree(readModel<ZeppelinParagraph>(body))
    }
}

class ZeppelinParagraphConfigHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("PUT", params,
            "/notebook/${params.requireText("noteId")}/paragraph/" +
                "${params.requireText("paragraphId")}/config",
            params.requireNode("config"))
    }
}

private fun ObjectMapper.paragraphBody(params: JsonNode): com.fasterxml.jackson.databind.node.ObjectNode {
    val body = createObjectNode()
    params.get("title")?.takeIf { it.isTextual }?.let { body.put("title", it.asText()) }
    params.get("text")?.takeIf { it.isTextual }?.let { body.put("text", it.asText()) }
    return body
}
