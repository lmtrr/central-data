package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path

internal const val DIRECTORY = "DIRECTORY"

internal fun refuseRoot(path: String) {
    if (path.trimEnd('/').isEmpty()) throw InvalidParamsException("The root folder cannot be changed")
}

abstract class HdfsHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override val userField = "HDFS user"

    protected fun fsPath(params: JsonNode): String =
        params.requireText("path").takeIf { it.startsWith("/") }
            ?: throw InvalidParamsException("path must start with /")

    protected fun opUrl(params: JsonNode, op: String, extra: String = "", path: String = fsPath(params)): String {
        val encodedPath = path.split("/").joinToString("/") { encodeUrlPart(it) }
        val user = params.optionalText("hdfsUser")
        val userParam = if (user == null) "" else "&user.name=${encodeUrlPart(user)}"
        return params.requireText("baseUrl").trimEnd('/') + "/webhdfs/v1" + encodedPath.trimEnd('/') +
            "?op=$op$extra$userParam"
    }

    protected fun getJson(params: JsonNode, op: String): JsonNode = json(params, opUrl(params, op))

    protected fun json(params: JsonNode, url: String, method: String = "GET"): JsonNode =
        content(params, bytes(params, url, method))

    protected fun content(params: JsonNode, response: HttpResponse<ByteArray>): JsonNode = content(params, response, response.body())

    private fun content(params: JsonNode, response: HttpResponse<*>, body: ByteArray): JsonNode {
        if (response.statusCode() !in 200..299) throw failure(params, response, body)
        return parseJson(decodeBody(body, response.headers()), params, response.uri())
    }

    protected fun bytes(params: JsonNode, url: String, method: String = "GET",
                        upload: HttpRequest.BodyPublisher? = null): HttpResponse<ByteArray> =
        exchange(request(method, url, basicCredentials(params), null, params, upload), params, null,
            HttpResponse.BodyHandlers.ofByteArray())

    protected fun failure(params: JsonNode, response: HttpResponse<ByteArray>): RuntimeException = failure(params, response, response.body())

    private fun failure(params: JsonNode, response: HttpResponse<*>, body: ByteArray): RuntimeException {
        if (isStandby(response, body)) return standbyServer(NAME_NODE, params)
        val error = failureReason(body, response.headers())?.let { RuntimeException(it) }
            ?: statusFailure(response, params)
        if (!isProxyFailure(response.statusCode(), response.request().method(), response.uri(), params)) return error
        return UnreachableServerException(response.uri(), error.message.orEmpty(), error)
    }

    private fun isStandby(response: HttpResponse<*>, body: ByteArray): Boolean {
        if (response.statusCode() != HttpURLConnection.HTTP_FORBIDDEN) return false
        val reply = runCatching { mapper.readTree(decodeBody(body, response.headers())) }.getOrNull()
        return reply?.at("/RemoteException/exception")?.asText() == STANDBY_EXCEPTION
    }

    // The NameNode does not serve file data. It gives the address of a DataNode.
    protected fun createUrl(params: JsonNode, extra: String, path: String): String {
        val response = bytes(params, opUrl(params, "CREATE", "&noredirect=true$extra", path), "PUT")
        return dataUrl(params, response, response.body())
    }

    private fun open(params: JsonNode, range: String = ""): HttpResponse<InputStream> {
        val response = stream(params, opUrl(params, "OPEN", "&noredirect=true$range"))
        if (hasFileData(response)) return response
        return stream(params, dataUrl(params, response, readBody(response, params) { it.readAllBytes() }))
    }

    private fun stream(params: JsonNode, url: String): HttpResponse<InputStream> =
        exchange(request("GET", url, basicCredentials(params), null, params, acceptGzip = false), params, null,
            HttpResponse.BodyHandlers.ofInputStream())

    // The HttpFS server of Hadoop 2 ignores "noredirect" and sends the file at once. An address comes as JSON.
    private fun hasFileData(response: HttpResponse<*>): Boolean = response.statusCode() == HttpURLConnection.HTTP_OK &&
        response.headers().firstValue("Content-Type").orElse("").startsWith(FILE_DATA_TYPE, ignoreCase = true)

    private fun dataUrl(params: JsonNode, response: HttpResponse<*>, body: ByteArray): String {
        val address = when (response.statusCode()) {
            in 200..299 -> content(params, response, body).get("Location")?.asText()
            in REDIRECTS -> response.headers().firstValue("Location").orElse(null)
            else -> throw failure(params, response, body)
        }?.replace(NOT_ASCII) { encodeUrlPart(it.value) } ?: throw RuntimeException("WebHDFS did not return a data location")
        val uri = response.uri().resolve(address)
        val dataNode = params.optionalText("dataNodeUrl")
            ?: return "$uri"
        return dataNode.trimEnd('/') + uri.rawPath + "?" + uri.rawQuery
    }

    protected fun readRange(params: JsonNode, offset: Long, length: Long): ByteArray {
        val response = open(params, "&offset=$offset&length=$length")
        val body = readBody(response, params) { it.readAllBytes() }
        if (response.statusCode() !in 200..299) throw failure(params, response, body)
        return body
    }

    protected fun download(params: JsonNode, dest: LocalDestination, transfer: Transfer = Transfer()): Long {
        return dest.save { temp ->
            // The client can write to a file for a short time after an interrupt, so this thread writes the file.
            val response = open(params)
            readBody(response, params) { body -> save(params, response, transfer.counted(body), temp, transfer) }
            transfer.checkStop()
        }
    }

    private fun save(params: JsonNode, response: HttpResponse<*>, body: InputStream, temp: Path, transfer: Transfer) {
        if (response.statusCode() != HttpURLConnection.HTTP_OK) {
            throw statusFailure(response, params)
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

    private companion object {
        // WebHDFS does not encode these letters in the address. The HTTP client would join a letter and its separate accent,
        // and this is the name of a different file.
        val NOT_ASCII = Regex("[^\\x00-\\x7F]+")
        const val FILE_DATA_TYPE = "application/octet-stream"
        const val STANDBY_EXCEPTION = "StandbyException"
    }
}
