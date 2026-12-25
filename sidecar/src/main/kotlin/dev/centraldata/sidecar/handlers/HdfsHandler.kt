package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path

internal const val DIRECTORY = "DIRECTORY"

internal fun refuseRoot(path: String) {
    if (path.trimEnd('/').isEmpty()) throw InvalidParamsException("The root folder cannot be changed")
}

abstract class HdfsHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    protected fun fsPath(params: JsonNode): String =
        params.requireText("path").takeIf { it.startsWith("/") }
            ?: throw InvalidParamsException("path must start with /")

    protected fun opUrl(params: JsonNode, op: String, extra: String = "", path: String = fsPath(params)): String {
        val encodedPath = path.split("/").joinToString("/") { encode(it) }
        val user = params.get("hdfsUser")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }
        val userParam = if (user == null) "" else "&user.name=${encode(user)}"
        return params.requireText("baseUrl").trimEnd('/') + "/webhdfs/v1" + encodedPath.trimEnd('/') +
            "?op=$op$extra$userParam"
    }

    protected fun getJson(params: JsonNode, op: String): JsonNode = json(params, opUrl(params, op))

    protected fun json(params: JsonNode, url: String, method: String = "GET"): JsonNode =
        content(params, bytes(params, url, method))

    protected fun content(params: JsonNode, response: HttpResponse<ByteArray>): JsonNode {
        if (response.statusCode() !in 200..299) throw failure(params, response)
        return parseJson(decodeBody(response.body(), response.headers()), params, response.uri())
    }

    protected fun bytes(params: JsonNode, url: String, method: String = "GET", upload: HttpRequest.BodyPublisher? = null,
                        acceptGzip: Boolean = true): HttpResponse<ByteArray> =
        exchange(request(method, url, basicCredentials(params), null, params, upload, acceptGzip), params, null,
            HttpResponse.BodyHandlers.ofByteArray())

    protected fun failure(params: JsonNode, response: HttpResponse<ByteArray>): RuntimeException {
        if (isStandby(response)) return standbyServer(NAME_NODE, params)
        val error = failureReason(response)?.let { RuntimeException(it) }
            ?: HttpStatusException(response.statusCode(), realUrl(params, response.uri()))
        if (!isProxyFailure(response.statusCode(), response.request().method(), response.uri(), params)) return error
        return UnreachableServerException(response.uri(), error.message.orEmpty(), error)
    }

    private fun isStandby(response: HttpResponse<ByteArray>): Boolean {
        if (response.statusCode() != HttpURLConnection.HTTP_FORBIDDEN) return false
        val reply = runCatching { mapper.readTree(decodeBody(response.body(), response.headers())) }.getOrNull()
        return reply?.at("/RemoteException/exception")?.asText() == STANDBY_EXCEPTION
    }

    // The NameNode does not serve file data. It gives the address of a DataNode.
    protected fun dataUrl(params: JsonNode, range: String = "", op: String = "OPEN", method: String = "GET",
                          path: String = fsPath(params)): String {
        val response = bytes(params, opUrl(params, op, "&noredirect=true$range", path), method)
        val location = when (response.statusCode()) {
            in 200..299 -> content(params, response).get("Location")?.asText()
            in REDIRECTS -> response.headers().firstValue("Location").orElse(null)
            else -> throw failure(params, response)
        }?.replace(NOT_ASCII) { encode(it.value) } ?: throw RuntimeException("WebHDFS did not return a data location")
        val dataNode = params.get("dataNodeUrl")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }
            ?: return location
        val uri = URI.create(location)
        return dataNode.trimEnd('/') + uri.rawPath + "?" + uri.rawQuery
    }

    protected fun readRange(params: JsonNode, offset: Long, length: Long): ByteArray {
        val response = bytes(params, dataUrl(params, "&offset=$offset&length=$length"), acceptGzip = false)
        if (response.statusCode() !in 200..299) throw failure(params, response)
        return response.body()
    }

    protected fun download(params: JsonNode, dest: LocalDestination, transfer: Transfer = Transfer()): Long {
        val request = request("GET", dataUrl(params), basicCredentials(params), null, params, acceptGzip = false)
        return dest.save { temp ->
            // The client can write to a file for a short time after an interrupt, so this thread writes the file.
            val response = exchange(request, params, null, HttpResponse.BodyHandlers.ofInputStream())
            response.body().use { body -> save(params, response, transfer.counted(body), temp, transfer) }
            transfer.checkStop()
        }
    }

    private fun save(params: JsonNode, response: HttpResponse<*>, body: InputStream, temp: Path, transfer: Transfer) {
        if (response.statusCode() != HttpURLConnection.HTTP_OK) {
            throw HttpStatusException(response.statusCode(), realUrl(params, response.request().uri()))
        }
        transfer.total = response.headers().firstValueAsLong("Content-Length").let { if (it.isPresent) it.asLong else null }
        Files.copy(body, temp)
    }

    /** Gives null when nothing exists at [path]. */
    protected fun status(params: JsonNode, path: String): JsonNode? {
        val response = bytes(params, opUrl(params, "GETFILESTATUS", path = path))
        if (response.statusCode() == HttpURLConnection.HTTP_NOT_FOUND) return null
        return content(params, response).get("FileStatus")
    }

    protected fun setPermission(params: JsonNode, path: String, permission: String) {
        // WebHDFS gives an answer without a body here.
        val response = bytes(params, opUrl(params, "SETPERMISSION", "&permission=$permission", path), "PUT")
        if (response.statusCode() !in 200..299) throw failure(params, response)
    }

    // WebHDFS answers "false" with status 200 when the NameNode refuses a change.
    protected fun change(params: JsonNode, op: String, method: String, extra: String, refused: String): JsonNode {
        refuseRoot(fsPath(params))
        if (json(params, opUrl(params, op, extra), method).get("boolean")?.asBoolean() != true) throw RuntimeException(refused)
        return mapper.createObjectNode()
    }

    protected fun encode(value: String) = URLEncoder.encode(value, Charsets.UTF_8).replace("+", "%20")

    private companion object {
        val REDIRECTS = 300..399
        // WebHDFS does not encode these letters in the address. The HTTP client would join a letter and its separate accent,
        // and this is the name of a different file.
        val NOT_ASCII = Regex("[^\\x00-\\x7F]+")
        const val STANDBY_EXCEPTION = "StandbyException"
    }
}
