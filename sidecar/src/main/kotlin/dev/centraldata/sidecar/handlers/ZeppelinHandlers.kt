package dev.centraldata.sidecar.handlers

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
        if (!body.hasNonNull("status")) throw UnreadableAnswerException()
        val status = body.get("status").asText()
        if (status != "OK") {
            throw RuntimeException(body.text("message") ?: "Zeppelin error ($status)")
        }
        return body.get("body") ?: mapper.nullNode()
    }

    protected fun unwrap(method: String, params: JsonNode, path: String, body: JsonNode? = null,
                         isLoggedIn: Boolean = false): JsonNode {
        val request = { envelope(sendJson(method, api(params), path, basicCredentials(params), body, params, sessionKey(params))) }
        if (isLoggedIn) return withPermissionMessage(params.requireText("zeppelinUser"), request)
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

    protected fun noteJobs(params: JsonNode): ZeppelinNoteJobs {
        val body = unwrap("GET", params, jobPath(params))
        // Zeppelin 0.8 gives only the list of paragraphs.
        if (body.isArray) return ZeppelinNoteJobs(id = params.requireText("noteId"), paragraphs = readModel(body))
        return readModel(body)
    }

    // A WebSocket message must carry the ticket of the session. Zeppelin gives the anonymous ticket to a client that is not logged in.
    protected fun ticket(params: JsonNode): ZeppelinTicket {
        val anonymous = fetchTicket(params)
        if (anonymous.principal != ZeppelinTicket.ANONYMOUS || !hasLoginUser(params)) return anonymous
        try {
            login(params)
        } catch (e: HttpStatusException) {
            // Zeppelin without Shiro answers each login with this status.
            if (e.status == HttpURLConnection.HTTP_INTERNAL_ERROR) return anonymous
            throw e
        }
        return fetchTicket(params)
    }

    private fun hasLoginUser(params: JsonNode): Boolean =
        !params.get("zeppelinUser")?.takeIf { it.isTextual }?.asText().isNullOrEmpty() &&
            params.get("zeppelinAnonymous")?.asBoolean() != true

    /** Logs in when the server needs it, also when a session is open. Returns true after a login. */
    protected fun logInAgain(params: JsonNode): Boolean {
        if (!hasLoginUser(params) || !needsLogin(params)) return false
        login(params)
        return true
    }

    // The session can come from an old password, so this request has no cookies.
    private fun needsLogin(params: JsonNode): Boolean = try {
        sendJson("GET", api(params), TICKET_PATH, basicCredentials(params), params = params, cookieKey = null)
        false
    } catch (e: HttpStatusException) {
        if (e.status !in LOGIN_REQUIRED_STATUSES) throw e
        true
    }

    private fun fetchTicket(params: JsonNode): ZeppelinTicket =
        readModel<ZeppelinTicket>(unwrap("GET", params, TICKET_PATH))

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

    protected companion object {
        const val TICKET_PATH = "/security/ticket"
        private val logins = ZeppelinLogins()

        // Zeppelin with Shiro form authentication answers a request without a session
        // with a redirect to the login page, not with 401.
        private val REDIRECTS = 300..399
        private val PERMISSION_STATUSES = listOf(HttpURLConnection.HTTP_UNAUTHORIZED, HttpURLConnection.HTTP_FORBIDDEN)
        private val LOGIN_REQUIRED_STATUSES = REDIRECTS + PERMISSION_STATUSES
        private const val LOGIN_REQUIRED_MESSAGE = "Zeppelin requires a login. " +
            "Clear \"Log in as anonymous\" in the connection settings and set the user name and the password."
    }
}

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

class ZeppelinNotesHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = unwrap("GET", params, "/notebook")
        return mapper.valueToTree(readModel<List<ZeppelinNoteInfo>>(body))
    }
}

class ZeppelinNoteGetHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = unwrap("GET", params, "/notebook/${params.requireText("noteId")}")
        return mapper.valueToTree(readModel<ZeppelinNote>(body))
    }
}

class ZeppelinNoteCreateHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val path = params.requireText("path")
        return unwrap("POST", params, "/notebook", newNoteBody(mapper, path).put("addingEmptyParagraph", true))
    }
}

/** Zeppelin 0.12.1 changed the field "name" to "notePath". Each version ignores the field that it does not know. */
private fun newNoteBody(mapper: ObjectMapper, path: String) = mapper.createObjectNode().put("name", path).put("notePath", path)

class ZeppelinNoteDuplicateHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = newNoteBody(mapper, params.requireText("path"))
        return unwrap("POST", params, "/notebook/${params.requireText("noteId")}", body)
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
        val root = exactNumbers.readTree(note)
        val removedValues = removePasswords(root)
        val content = if (removedValues == 0) note else exactNumbers.writerWithDefaultPrettyPrinter().writeValueAsString(root)
        java.nio.file.Files.writeString(dest, content)
        return mapper.createObjectNode().put("bytes", java.nio.file.Files.size(dest)).put("removedValues", removedValues)
    }

    private fun removePasswords(note: JsonNode): Int {
        val texts = note.path("paragraphs").map { it.path("text").textValue().orEmpty() }
        val fromParagraphs = note.path("paragraphs").zip(texts).sumOf { (paragraph, text) ->
            val code = ZeppelinFormCode(text)
            removeValues(paragraph.at("/settings/params"), paragraph.at("/settings/forms")) { name, form ->
                isCellPassword(name, form, code)
            }
        }
        val noteCode = ZeppelinFormCode(texts.joinToString("\n"))
        return fromParagraphs + removeValues(note.path("noteParams"), note.path("noteForms")) { name, form ->
            isNotePassword(name, form, noteCode)
        }
    }

    /** Zeppelin 0.12.1 sends no type, so there the code must show the passwords. */
    private fun isCellPassword(name: String, form: JsonNode, code: ZeppelinFormCode): Boolean {
        val type = form.path("type").textValue()
        if (type != null) return type == PASSWORD_TYPE
        return !form.hasNonNull("options") && code.canMakePassword(name)
    }

    /** After a Python run, Zeppelin gives the type of a text field to a password of the note. So only the code is a proof. */
    private fun isNotePassword(name: String, form: JsonNode, code: ZeppelinFormCode): Boolean {
        if (form.hasNonNull("options")) return false
        return form.path("type").textValue() == PASSWORD_TYPE || !code.showsNoteText(name)
    }

    /** Returns the number of names that lost a value. */
    private fun removeValues(params: JsonNode, forms: JsonNode, isPassword: (String, JsonNode) -> Boolean): Int {
        val names = listOf(params, forms).flatMap { it.fieldNames().asSequence() }.toSet()
        return names.filter { isPassword(it, forms.path(it)) }.count { name ->
            val saved = (params as? ObjectNode)?.remove(name)
            val default = (forms.path(name) as? ObjectNode)?.remove("defaultValue")
            listOfNotNull(saved, default).any { it.asText().isNotEmpty() }
        }
    }

    private companion object {
        const val PASSWORD_TYPE = "Password"
        // A double would change the digits of a long number of the note.
        val exactNumbers: ObjectMapper = ObjectMapper().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
            .setNodeFactory(JsonNodeFactory.withExactBigDecimals(true))
    }
}

/** The forms that a text shows. The same rules are in src/zeppelin/forms.ts. */
private class ZeppelinFormCode(private val text: String) {
    private val passwords = literalNames(PASSWORD_TEMPLATE, PASSWORD_CALL)
    private val textForms = literalNames(TEXT_TEMPLATE, TEXT_CALL)
    private val noteTextForms = literalNames(NOTE_TEXT_TEMPLATE, NOTE_TEXT_CALL)
    private val hasComputedPassword = COMPUTED_PASSWORD_CALL.containsMatchIn(text)

    /** The value of a name that the text does not contain can be an old password. */
    fun canMakePassword(name: String): Boolean =
        name in passwords || (hasComputedPassword && name !in textForms) || !contains(name)

    fun showsNoteText(name: String): Boolean = name in noteTextForms && name !in passwords

    private fun contains(name: String): Boolean =
        Regex("""(?<![\p{L}\p{N}_])${Regex.escape(name)}(?![\p{L}\p{N}_])""").containsMatchIn(text)

    private fun literalNames(vararg patterns: Regex): Set<String> =
        patterns.flatMap { it.findAll(text) }.mapNotNull { it.groups["name"]?.value?.trim() }.toSet()

    companion object {
        private const val LITERAL_NAME =
            """(?:name\s*=\s*)?(?<quote>["'])(?<name>(?:(?!\k<quote>)[^\\\n])*)\k<quote>\s*[,)]"""
        private val PASSWORD_TEMPLATE = Regex("""\$\{\s*password\s*:(?<name>[^=}(]+)""")
        private val PASSWORD_CALL = Regex("""\.\s*(?:password|notePassword)\s*\(\s*$LITERAL_NAME""")
        private val TEXT_TEMPLATE = Regex("""\$\{(?<name>[^=}(]+)""")
        private val TEXT_CALL = Regex("""\bz\s*\.\s*(?:input|textbox|noteInput|noteTextbox)\s*\(\s*$LITERAL_NAME""")
        private val NOTE_TEXT_TEMPLATE = Regex("""\$\$\{(?<name>[^=}(]+)""")
        private val NOTE_TEXT_CALL = Regex("""\bz\s*\.\s*(?:noteInput|noteTextbox)\s*\(\s*$LITERAL_NAME""")
        private val COMPUTED_PASSWORD_CALL = Regex("""\.\s*password\s*\(\s*(?!$LITERAL_NAME|[\s)])""")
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
