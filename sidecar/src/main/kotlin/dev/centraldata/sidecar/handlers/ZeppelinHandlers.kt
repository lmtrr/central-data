package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.JsonNodeFactory
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.model.ZeppelinNote
import dev.centraldata.sidecar.model.ZeppelinNoteInfo
import dev.centraldata.sidecar.model.ZeppelinParagraph
import dev.centraldata.sidecar.model.ZeppelinNoteJobs
import dev.centraldata.sidecar.model.ZeppelinTicket
import dev.centraldata.sidecar.requireText
import dev.centraldata.sidecar.requireNode
import java.net.HttpURLConnection

abstract class ZeppelinHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    protected open val sendsRefusedPasswordAgain = false

    protected fun api(params: JsonNode): String =
        params.requireText("url").trimEnd('/') + "/api"

    // Two connections with different users must not share the cookies of one server.
    protected fun sessionKey(params: JsonNode): String = accountKey(params, api(params))

    // The local port of a tunnel can change, so the memory of a refused login needs the real address.
    private fun refusalKey(params: JsonNode): String =
        accountKey(params, realUrl(params, java.net.URI.create(api(params))))

    private fun accountKey(params: JsonNode, url: String): String = mapper.createArrayNode()
        .add(url)
        .add(params.get("zeppelinUser")?.takeIf { it.isTextual }?.asText().orEmpty())
        .add(params.get("zeppelinAnonymous")?.asBoolean() == true)
        .add(params.get("username")?.takeIf { it.isTextual }?.asText().orEmpty())
        .toString()

    protected fun envelope(body: JsonNode): JsonNode {
        val status = body.get("status")?.asText()
        if (status != "OK") {
            throw RuntimeException(body.get("message")?.asText() ?: "Zeppelin error ($status)")
        }
        return body.get("body") ?: mapper.nullNode()
    }

    protected fun unwrap(method: String, params: JsonNode, path: String, body: JsonNode? = null): JsonNode {
        val request = { envelope(sendJson(method, api(params), path, basicCredentials(params), body, params, sessionKey(params))) }
        return try {
            request()
        } catch (e: HttpStatusException) {
            if (e.status !in LOGIN_REQUIRED_STATUSES) throw e
            if (params.get("zeppelinAnonymous")?.asBoolean() == true) {
                if (e.status in REDIRECTS) throw RuntimeException(LOGIN_REQUIRED_MESSAGE, e)
                throw e
            }
            login(params)
            withPermissionMessage(params.requireText("zeppelinUser"), request)
        }
    }

    private fun withPermissionMessage(user: String, request: () -> JsonNode): JsonNode = try {
        request()
    } catch (e: HttpStatusException) {
        // The reason of Zeppelin tells more, for example which users can read the note.
        val hasReason = e.status == HttpURLConnection.HTTP_FORBIDDEN && e.reason != null
        if (e.status !in PERMISSION_STATUSES || hasReason) throw e
        throw ZeppelinPermissionException(user, e)
    }

    protected fun jobPath(params: JsonNode): String = "/notebook/job/${params.requireText("noteId")}"

    protected fun noteJobs(params: JsonNode): ZeppelinNoteJobs =
        modelMapper.treeToValue(unwrap("GET", params, jobPath(params)), ZeppelinNoteJobs::class.java)

    // A WebSocket message must carry the ticket of the session. Zeppelin gives the anonymous ticket to a client that is not logged in.
    protected fun ticket(params: JsonNode): ZeppelinTicket {
        val anonymous = fetchTicket(params)
        val user = params.get("zeppelinUser")?.takeIf { it.isTextual }?.asText().orEmpty()
        val mustLogIn = anonymous.principal == ZeppelinTicket.ANONYMOUS && user.isNotEmpty() &&
            params.get("zeppelinAnonymous")?.asBoolean() != true
        if (!mustLogIn) return anonymous
        login(params)
        return fetchTicket(params)
    }

    private fun fetchTicket(params: JsonNode): ZeppelinTicket =
        modelMapper.treeToValue(unwrap("GET", params, "/security/ticket"), ZeppelinTicket::class.java)

    private fun login(params: JsonNode) {
        val user = params.get("zeppelinUser")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }
            ?: throw RuntimeException("Zeppelin login failed: no user name configured")
        val password = params.get("zeppelinPassword")?.takeIf { it.isTextual }?.asText()
            ?: throw RuntimeException("Zeppelin login failed: no password configured")
        val client = httpClient(params, java.net.URI.create(api(params)), sessionKey(params))
        val credentials = ZeppelinCredentials(refusalKey(params), user, password)
        logins.login(credentials, client, sendsRefusedPasswordAgain) { sendLogin(params, client, user, password) }
    }

    private fun sendLogin(params: JsonNode, client: java.net.http.HttpClient, user: String, password: String) {
        val form = "userName=${java.net.URLEncoder.encode(user, Charsets.UTF_8)}" +
            "&password=${java.net.URLEncoder.encode(password, Charsets.UTF_8)}"
        val requestBuilder = java.net.http.HttpRequest
            .newBuilder(java.net.URI.create(api(params) + "/login"))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .timeout(java.time.Duration.ofSeconds(timeoutSec(params)))
            .POST(java.net.http.HttpRequest.BodyPublishers.ofString(form))
        basicCredentials(params)?.let { requestBuilder.header("Authorization", it.header()) }
        tunneledAuthority(params, java.net.URI.create(api(params)))?.let { requestBuilder.header("Host", it) }
        val request = requestBuilder.build()
        val response = try {
            client.send(request, java.net.http.HttpResponse.BodyHandlers.ofString())
        } catch (e: java.net.http.HttpTimeoutException) {
            throw RuntimeException("Zeppelin login timed out after ${timeoutSec(params)} s")
        } catch (e: InterruptedException) {
            // The requests that wait for this login also get this exception, but nothing interrupted their threads.
            Thread.currentThread().interrupt()
            throw RuntimeException("The Zeppelin login was interrupted", e)
        }
        if (response.statusCode() == HttpURLConnection.HTTP_FORBIDDEN) {
            throw ZeppelinLoginRefusedException(user)
        }
        if (response.statusCode() !in 200..299) {
            throw HttpStatusException(response.statusCode(), realUrl(params, request.uri()))
        }
    }

    private companion object {
        val logins = ZeppelinLogins()

        // Zeppelin with Shiro form authentication answers a request without a session
        // with a redirect to the login page, not with 401.
        val REDIRECTS = 300..399
        val PERMISSION_STATUSES = listOf(HttpURLConnection.HTTP_UNAUTHORIZED, HttpURLConnection.HTTP_FORBIDDEN)
        val LOGIN_REQUIRED_STATUSES = REDIRECTS + PERMISSION_STATUSES
        const val LOGIN_REQUIRED_MESSAGE = "Zeppelin requires a login. " +
            "Clear \"Log in as anonymous\" in the connection settings and set the user name and the password."
    }
}

class ZeppelinVersionHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    // The connection test and the settings window send this method.
    override val sendsRefusedPasswordAgain = true

    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("GET", params, "/version")
    }
}

class ZeppelinNotesHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = unwrap("GET", params, "/notebook")
        val notes: List<ZeppelinNoteInfo> =
            modelMapper.readValue(body.traverse(), object : TypeReference<List<ZeppelinNoteInfo>>() {})
        return mapper.valueToTree(notes)
    }
}

class ZeppelinNoteGetHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = unwrap("GET", params, "/notebook/${params.requireText("noteId")}")
        return mapper.valueToTree(modelMapper.treeToValue(body, ZeppelinNote::class.java))
    }
}

class ZeppelinNoteCreateHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val path = params.requireText("path")
        // Zeppelin 0.12.1 changed the field "name" to "notePath". Each version ignores the field that it does not know.
        val body = mapper.createObjectNode().put("name", path).put("notePath", path).put("addingEmptyParagraph", true)
        return unwrap("POST", params, "/notebook", body)
    }
}

class ZeppelinNoteRenameHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = mapper.createObjectNode().put("name", params.requireText("path"))
        return unwrap("PUT", params, "/notebook/${params.requireText("noteId")}/rename", body)
    }
}

class ZeppelinNoteDeleteHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("DELETE", params, "/notebook/${params.requireText("noteId")}")
    }
}

class ZeppelinNoteRunAllHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("POST", params, "/notebook/job/${params.requireText("noteId")}")
    }
}

class ZeppelinNoteStopAllHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val cancelled = mutableSetOf<ZeppelinActiveCell>()
        repeat(STOP_CHECKS) {
            val jobs = noteJobs(params)
            val active = activeCells(jobs)
            if (active.isEmpty() && !jobs.isRunning) return mapper.nullNode()
            // Some interpreters stop slowly, so a cell gets one cancel for each status.
            val started = active - cancelled
            started.forEach { cancel(params, it) }
            cancelled += started
            Thread.sleep(STOP_CHECK_INTERVAL_MS)
        }
        val jobs = noteJobs(params)
        val active = activeCells(jobs)
        val onlySlowCells = active.isNotEmpty() && cancelled.containsAll(active)
        if (onlySlowCells || (active.isEmpty() && !jobs.isRunning)) return mapper.nullNode()
        // This request also sets an abort flag on idle cells, and their next run then ends at once. Use it last.
        return unwrap("DELETE", params, jobPath(params))
    }

    // After the cancel of a running cell, Zeppelin starts the next pending cell. Thus the pending cells are first.
    private fun activeCells(jobs: ZeppelinNoteJobs): List<ZeppelinActiveCell> = ACTIVE_STATUSES.flatMap { status ->
        jobs.paragraphs.filter { it.status == status }.map { ZeppelinActiveCell(it.id, status) }
    }

    private fun cancel(params: JsonNode, cell: ZeppelinActiveCell) {
        try {
            unwrap("DELETE", params, "${jobPath(params)}/${cell.id}")
        } catch (e: HttpStatusException) {
            // Zeppelin can refuse the cancel of a cell that ended after the read.
            if (activeCells(noteJobs(params)).any { it.id == cell.id }) throw e
        }
    }

    private companion object {
        const val STOP_CHECKS = 8
        const val STOP_CHECK_INTERVAL_MS = 400L
        val ACTIVE_STATUSES = listOf("PENDING", "RUNNING")
    }
}

private data class ZeppelinActiveCell(val id: String, val status: String)

class ZeppelinNoteJobsHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return mapper.valueToTree(noteJobs(params))
    }
}

class ZeppelinParagraphAddHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = mapper.paragraphBody(params)
        params.get("index")?.takeIf { it.isNumber || it.isTextual }
            ?.let { body.put("index", it.asInt()) }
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
        return mapper.valueToTree(modelMapper.treeToValue(body, ZeppelinParagraph::class.java))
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
        return unwrap("PUT", params, "/interpreter/setting/restart/${params.requireText("settingId")}", body)
    }
}

private fun ObjectMapper.paragraphBody(params: JsonNode): com.fasterxml.jackson.databind.node.ObjectNode {
    val body = createObjectNode()
    params.get("title")?.takeIf { it.isTextual }?.let { body.put("title", it.asText()) }
    params.get("text")?.takeIf { it.isTextual }?.let { body.put("text", it.asText()) }
    return body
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
            "/interpreter/setting/${params.requireText("settingId")}", params.requireNode("setting"))
    }
}

class ZeppelinSettingDeleteHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("DELETE", params, "/interpreter/setting/${params.requireText("settingId")}")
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
        return unwrap("DELETE", params, "/interpreter/repository/${params.requireText("repositoryId")}")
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

class ZeppelinNoteExportHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = unwrap("GET", params, "/notebook/export/${params.requireText("noteId")}")
        // Zeppelin returns the note as a JSON string inside the envelope.
        val note = if (body.isTextual) body.asText() else mapper.writeValueAsString(body)
        val dest = java.nio.file.Path.of(params.requireText("dest"))
        java.nio.file.Files.writeString(dest, withoutPasswords(note))
        return mapper.createObjectNode().put("bytes", java.nio.file.Files.size(dest))
    }

    private fun withoutPasswords(note: String): String {
        val root = exactNumbers.readTree(note)
        val removed = root.path("paragraphs").filter(::removePasswords)
        return if (removed.isEmpty()) note else exactNumbers.writerWithDefaultPrettyPrinter().writeValueAsString(root)
    }

    private fun removePasswords(paragraph: JsonNode): Boolean {
        val params = paragraph.at("/settings/params") as? ObjectNode
        val forms = paragraph.at("/settings/forms") as? ObjectNode
        val text = paragraph.path("text").textValue().orEmpty()
        val removed = (passwordNames(text, forms) + unknownNames(text, params, forms)).flatMap { name ->
            listOfNotNull(params?.remove(name), (forms?.get(name) as? ObjectNode)?.remove("defaultValue"))
        }
        return removed.isNotEmpty()
    }

    /** Zeppelin 0.12.1 sends no type. There, only the code shows that a form is a password. */
    private fun passwordNames(text: String, forms: ObjectNode?): Set<String> {
        val inText = PASSWORD_TEMPLATE.findAll(text).map { it.groupValues[1] } +
            PASSWORD_CALL.findAll(text).map { it.groupValues[2] }
        val typed = forms?.fieldNames()?.asSequence().orEmpty()
            .filter { forms?.path(it)?.path("type")?.asText() == PASSWORD_TYPE }
        return inText.map { it.trim() }.toSet() + typed
    }

    /** The value of a name that the text does not contain can be an old password. */
    private fun unknownNames(text: String, params: ObjectNode?, forms: ObjectNode?): Set<String> {
        val names = listOfNotNull(params, forms).flatMap { it.fieldNames().asSequence() }
        return names.filter { name ->
            val form = forms?.get(name)
            name !in text && form?.hasNonNull("options") != true && form?.hasNonNull("type") != true
        }.toSet()
    }

    private companion object {
        const val PASSWORD_TYPE = "Password"
        val PASSWORD_TEMPLATE = Regex("""\$\{\s*password\s*:([^=}(]+)""")
        val PASSWORD_CALL = Regex("""\.\s*password\s*\(\s*(?:name\s*=\s*)?(["'])(.*?)\1""")
        // A double would change the digits of a long number of the note.
        val exactNumbers: ObjectMapper = ObjectMapper().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
            .setNodeFactory(JsonNodeFactory.withExactBigDecimals(true))
    }
}

class ZeppelinNoteImportHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val source = java.io.File(params.requireText("source"))
        if (!source.isFile) throw InvalidParamsException("File not found: $source")
        val note = runCatching { mapper.readTree(source) }.getOrNull()?.takeIf { it.isObject && it.has("paragraphs") }
            ?: throw RuntimeException("The file is not a Zeppelin note.")
        val folder = params.get("folder")?.takeIf { it.isTextual }?.asText().orEmpty().trim('/')
        val name = note.get("name")?.asText()?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
            ?: source.nameWithoutExtension
        val notePath = "/" + listOf(folder, name).filter { it.isNotEmpty() }.joinToString("/")
        val encoded = java.net.URLEncoder.encode(notePath, Charsets.UTF_8).replace("+", "%20")
        val noteId = unwrap("POST", params, "/notebook/import?notePath=$encoded", note)
        return mapper.createObjectNode().put("noteId", noteId.asText()).put("path", notePath)
    }
}

class ZeppelinNoteClearHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("PUT", params, "/notebook/${params.requireText("noteId")}/clear")
    }
}
