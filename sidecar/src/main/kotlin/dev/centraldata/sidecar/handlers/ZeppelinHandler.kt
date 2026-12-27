package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.model.ZeppelinNoteJobs
import dev.centraldata.sidecar.model.ZeppelinTicket
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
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
        .add(params.optionalText("zeppelinUser").orEmpty())
        .add(params.get("zeppelinAnonymous")?.asBoolean() == true)
        .add(params.optionalText("username").orEmpty())
        .toString()

    protected fun envelope(body: JsonNode): JsonNode {
        if (!body.hasNonNull("status")) throw UnreadableAnswerException()
        val status = body.get("status").asText()
        if (status !in SUCCESS_STATUSES) {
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
        params.optionalText("zeppelinUser") != null &&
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
        val user = params.optionalText("zeppelinUser")
            ?: throw RuntimeException("Zeppelin login failed: no user name configured")
        val password = params.get("zeppelinPassword")?.takeIf { it.isTextual }?.asText()
            ?: throw RuntimeException(MISSING_PASSWORD)
        val client = httpClientFor(params, java.net.URI.create(api(params)), sessionKey(params))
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
            replaceClient(client)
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
            throw statusFailure(response, params)
        }
    }

    protected companion object {
        const val TICKET_PATH = "/security/ticket"
        private val logins = ZeppelinLogins()

        // Zeppelin 0.7 gives "CREATED" for a new note or paragraph.
        private val SUCCESS_STATUSES = setOf("OK", "CREATED")

        // Zeppelin with Shiro form authentication answers a request without a session
        // with a redirect to the login page, not with 401.
        private val REDIRECTS = 300..399
        private val PERMISSION_STATUSES = listOf(HttpURLConnection.HTTP_UNAUTHORIZED, HttpURLConnection.HTTP_FORBIDDEN)
        private val LOGIN_REQUIRED_STATUSES = REDIRECTS + PERMISSION_STATUSES
        private const val LOGIN_REQUIRED_MESSAGE = "Zeppelin requires a login. " +
            "Clear \"Log in as anonymous\" in the connection settings and set the user name and the password."
    }
}
