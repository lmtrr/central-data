package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials
import software.amazon.awssdk.auth.credentials.AwsCredentialsProvider
import software.amazon.awssdk.auth.credentials.DefaultCredentialsProvider
import software.amazon.awssdk.auth.credentials.ProfileCredentialsProvider
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider
import software.amazon.awssdk.awscore.exception.AwsServiceException
import software.amazon.awssdk.core.exception.ApiCallTimeoutException
import software.amazon.awssdk.core.exception.SdkClientException
import software.amazon.awssdk.core.exception.SdkException
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.GetObjectRequest
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.time.Duration
import java.util.UUID

private const val DELIMITER = "/"

internal fun registerS3(dispatcher: Dispatcher, mapper: ObjectMapper) {
    dispatcher.register("s3.list", S3ListHandler(mapper))
    dispatcher.register("s3.read", S3ReadHandler(mapper))
    dispatcher.register("s3.preview", S3PreviewHandler(mapper))
    dispatcher.register("s3.download", S3DownloadHandler(mapper))
}

abstract class S3Handler(protected val mapper: ObjectMapper) : RpcHandler {
    protected fun metadataLimit(params: JsonNode): Duration = Duration.ofSeconds(HttpGetHandler.timeoutSec(params))

    protected fun <T> withS3(params: JsonNode, limit: Duration?, action: (S3Client) -> T): T {
        val region = Region.of(params.requireText("region"))
        val builder = S3Client.builder().region(region).overrideConfiguration { it.apiCallTimeout(limit) }
        endpoint(params)?.let { builder.endpointOverride(it).forcePathStyle(true) }
        val credentials = credentials(params)
        try {
            return builder.credentialsProvider(credentials).build().use(action)
        } catch (e: SdkException) {
            throw RuntimeException(failureMessage(e, limit), e)
        } finally {
            // The S3 client does not close a provider that it did not create.
            (credentials as? AutoCloseable)?.close()
        }
    }

    protected fun download(params: JsonNode, key: String, dest: Path, limit: Duration?): Long {
        // Keep the old file until S3 has sent the complete object.
        val temp = dest.toAbsolutePath().resolveSibling(".central-data-${UUID.randomUUID()}.part")
        try {
            withS3(params, limit) { it.getObject(objectRequest(params, key).build(), temp) }
            val size = Files.size(temp)
            Files.move(temp, dest, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            return size
        } finally {
            Files.deleteIfExists(temp)
        }
    }

    protected fun objectRequest(params: JsonNode, key: String): GetObjectRequest.Builder =
        GetObjectRequest.builder().bucket(params.requireText("bucket")).key(key)

    protected fun optionalText(params: JsonNode, name: String): String? =
        params.get(name)?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotBlank() }

    private fun endpoint(params: JsonNode): URI? {
        val text = optionalText(params, "endpoint")?.trim() ?: return null
        return runCatching { URI(text) }.getOrNull()?.takeIf { it.scheme in ENDPOINT_SCHEMES && it.host != null }
            ?: throw InvalidParamsException("The endpoint must be an http or https URL")
    }

    private fun credentials(params: JsonNode): AwsCredentialsProvider {
        val accessKey = optionalText(params, "username")
        val secretKey = optionalText(params, "password")
        if (accessKey == null && secretKey == null) {
            return optionalText(params, "profile")?.let { profileCredentials(it.trim()) }
                ?: DefaultCredentialsProvider.builder().build()
        }
        if (accessKey == null) throw InvalidParamsException("The access key ID is missing. Enter the two keys or no key.")
        if (secretKey == null) throw InvalidParamsException("The secret access key is missing. Enter the two keys or no key.")
        return StaticCredentialsProvider.create(AwsBasicCredentials.create(accessKey, secretKey))
    }

    private fun profileCredentials(name: String): AwsCredentialsProvider {
        val provider = ProfileCredentialsProvider.create(name)
        try {
            provider.resolveCredentials()
            return provider
        } catch (e: RuntimeException) {
            provider.close()
            throw RuntimeException(
                "The AWS profile \"$name\" has no usable credentials. Check its name, or sign in to it.", e)
        }
    }

    private fun failureMessage(e: SdkException, limit: Duration?): String = when (e) {
        is AwsServiceException -> serviceMessage(e)
        is ApiCallTimeoutException -> "S3 did not answer in ${limit?.seconds} s"
        is SdkClientException -> clientMessage(e)
        else -> e.message ?: e.javaClass.simpleName
    }

    // The answer to a HEAD request has no body, so it has no error code.
    private fun serviceMessage(e: AwsServiceException): String {
        val details = e.awsErrorDetails()
        val code = details?.errorCode()?.takeIf { it.isNotBlank() }
        val message = details?.errorMessage()?.takeIf { it.isNotBlank() }
        if (code != null && message != null) return "$code: $message"
        if (e.statusCode() == HttpURLConnection.HTTP_FORBIDDEN) return "AccessDenied: The credentials do not give access"
        return listOfNotNull(code, "S3 answered with HTTP ${e.statusCode()}").joinToString(": ")
    }

    private fun clientMessage(e: SdkClientException): String {
        val message = e.message ?: e.javaClass.simpleName
        if (message.startsWith(NO_CREDENTIALS)) {
            return "No usable AWS credentials were found. Add an access key to the connection, " +
                "enter the name of an AWS profile, or sign in to your default AWS profile."
        }
        val cause = generateSequence<Throwable>(e) { it.cause }.firstOrNull { it is IOException } ?: return message
        return "The S3 request failed: ${cause.message ?: cause.javaClass.simpleName}"
    }

    companion object {
        private val ENDPOINT_SCHEMES = setOf("http", "https")
        private const val NO_CREDENTIALS = "Unable to load credentials"
    }
}

data class S3Folder(val name: String, val path: String)
data class S3ObjectEntry(val name: String, val key: String, val size: Long, val lastModified: String?, val storageClass: String?)
data class S3Page(val folders: List<S3Folder>, val objects: List<S3ObjectEntry>, val nextToken: String?)

class S3ListHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val prefix = params.get("prefix")?.takeIf { it.isTextual }?.asText().orEmpty()
        val response = withS3(params, metadataLimit(params)) { s3 ->
            s3.listObjectsV2 {
                it.bucket(bucket).prefix(prefix.ifEmpty { null }).delimiter(DELIMITER).maxKeys(MAX_KEYS)
                    .continuationToken(optionalText(params, "continuationToken"))
            }
        }
        val folders = response.commonPrefixes().map {
            // Two slashes in sequence give a folder with an empty name.
            S3Folder(it.prefix().removePrefix(prefix).removeSuffix(DELIMITER).ifEmpty { DELIMITER }, it.prefix())
        }
        val objects = response.contents().filter { it.key() != prefix }.map {
            S3ObjectEntry(it.key().removePrefix(prefix), it.key(), it.size() ?: 0L,
                it.lastModified()?.toString(), it.storageClassAsString())
        }
        return mapper.valueToTree(S3Page(folders, objects, response.nextContinuationToken()))
    }

    companion object {
        const val MAX_KEYS = 1000
    }
}

class S3ReadHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = params.requireText("key")
        val offset = params.get("offset")?.takeIf { it.isIntegralNumber }?.asLong() ?: 0L
        val length = params.get("length")?.takeIf { it.isIntegralNumber }?.asLong() ?: HdfsReadHandler.DEFAULT_READ_BYTES
        if (offset < 0) throw InvalidParamsException("offset must be 0 or more")
        if (length !in 1..MAX_READ_BYTES) throw InvalidParamsException("length must be from 1 to $MAX_READ_BYTES")
        val content = readRange(params, key, offset, length)
        val binary = content.any { it == HdfsReadHandler.ZERO_BYTE }
        if (binary) return mapper.valueToTree(HdfsChunk(offset, content.size, true, ""))
        // A shorter answer ends at the end of the object, so the limit did not cut a character.
        val cut = if (content.size < length) 0 else incompleteUtf8Tail(content)
        val size = content.size - cut
        return mapper.valueToTree(HdfsChunk(offset, size, false, String(content, 0, size, Charsets.UTF_8)))
    }

    private fun readRange(params: JsonNode, key: String, offset: Long, length: Long): ByteArray =
        withS3(params, metadataLimit(params)) { s3 ->
            val request = objectRequest(params, key).range("bytes=$offset-${offset + length - 1}").build()
            try {
                s3.getObjectAsBytes(request).asByteArray()
            } catch (e: AwsServiceException) {
                // S3 gives this status when no byte exists at the offset, for example in an empty object.
                if (e.statusCode() != RANGE_NOT_SATISFIABLE) throw e
                ByteArray(0)
            }
        }

    companion object {
        const val RANGE_NOT_SATISFIABLE = 416
        const val MAX_READ_BYTES = 8L * HdfsPreviewHandler.BYTES_PER_MB
    }
}

class S3PreviewHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = params.requireText("key")
        val extension = key.substringAfterLast('/').substringAfterLast('.', "")
        val format = previewFormat(extension)
        val limit = params.get("limit")?.takeIf { it.isInt }?.asInt() ?: FilePreviewHandler.DEFAULT_LIMIT
        val size = withS3(params, metadataLimit(params)) { s3 ->
            s3.headObject { it.bucket(bucket).key(key) }.contentLength() ?: 0L
        }
        if (size > HdfsPreviewHandler.MAX_PREVIEW_BYTES) {
            val maxMb = HdfsPreviewHandler.MAX_PREVIEW_BYTES / HdfsPreviewHandler.BYTES_PER_MB
            throw RuntimeException("The file is larger than $maxMb MB. Download it to see its content.")
        }
        val local = File.createTempFile("central-data-s3", ".$extension")
        try {
            download(params, key, local.toPath(), PREVIEW_TRANSFER_LIMIT)
            return format.preview(local, limit, mapper)
        } finally {
            local.delete()
        }
    }

    companion object {
        // The Rust shell stops the call at 120 s plus timeoutSec. This limit ends the transfer before that.
        private val PREVIEW_TRANSFER_LIMIT: Duration = Duration.ofSeconds(110)
    }
}

class S3DownloadHandler(mapper: ObjectMapper) : S3Handler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = params.requireText("key")
        val dest = Path.of(params.requireText("dest")).toAbsolutePath()
        if (Files.isDirectory(dest)) throw InvalidParamsException("The destination is a folder: $dest")
        if (!Files.isDirectory(dest.parent)) throw InvalidParamsException("The destination folder does not exist: ${dest.parent}")
        return mapper.createObjectNode().put("bytes", download(params, key, dest, limit = null))
    }
}
