package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.requireText
import dev.centraldata.sidecar.requireNode

class ZeppelinVersionHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("GET", params, "/version")
    }
}

/** Reads the version for the connection test. With Shiro, the version is open to all, so the ticket proves the access. */
class ZeppelinCheckHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    // The user asks for a new try with the same password.
    override val sendsRefusedPasswordAgain = true

    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val isLoggedIn = logInAgain(params)
        val version = unwrap("GET", params, "/version", isLoggedIn = isLoggedIn)
        unwrap("GET", params, TICKET_PATH, isLoggedIn = isLoggedIn)
        return version
    }
}

class ZeppelinInterpretersHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("GET", params, "/interpreter/setting")
    }
}

class ZeppelinInterpreterRestartHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = mapper.createObjectNode()
        params.get("noteId")?.takeIf { it.isTextual }?.let { body.put("noteId", it.asText()) }
        return unwrap("PUT", params, "/interpreter/setting/restart/${encodeUrlPart(params.requireText("settingId"))}", body)
    }
}

class ZeppelinInterpreterGroupsHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("GET", params, "/interpreter")
    }
}

class ZeppelinSettingCreateHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("POST", params, "/interpreter/setting", params.requireNode("setting"))
    }
}

class ZeppelinSettingUpdateHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("PUT", params,
            "/interpreter/setting/${encodeUrlPart(params.requireText("settingId"))}", params.requireNode("setting"))
    }
}

class ZeppelinSettingDeleteHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("DELETE", params, "/interpreter/setting/${encodeUrlPart(params.requireText("settingId"))}")
    }
}

class ZeppelinRepositoryListHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("GET", params, "/interpreter/repository")
    }
}

class ZeppelinRepositoryAddHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("POST", params, "/interpreter/repository", params.requireNode("repository"))
    }
}

class ZeppelinRepositoryDeleteHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("DELETE", params, "/interpreter/repository/${encodeUrlPart(params.requireText("repositoryId"))}")
    }
}
