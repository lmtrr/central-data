package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import software.amazon.awssdk.core.sync.RequestBody
import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.security.DigestInputStream
import java.security.MessageDigest
import java.time.Duration

// S3 and Azure Blob Storage give the same results, so that one view shows both.

internal const val DELIMITER = "/"
internal const val MAX_KEYS = 1000
internal const val PAGES_PER_CALL = 20

// The Rust shell stops the call at 120 s plus timeoutSec, and one more page can need timeoutSec.
internal val PAGES_TIME_LIMIT: Duration = Duration.ofSeconds(60)

internal val LINK_TIME: Duration = Duration.ofHours(1)

data class ObjectFolder(val name: String, val path: String)
data class ObjectEntry(val name: String, val key: String, val size: Long, val lastModified: String?, val storageClass: String?)
data class ObjectPage(val folders: List<ObjectFolder>, val objects: List<ObjectEntry>, val nextToken: String?)
data class FolderSize(val objects: Int, val bytes: Long, val lastModified: String?, val nextToken: String?)

internal fun metadataLimit(params: JsonNode): Duration = Duration.ofSeconds(HttpGetHandler.timeoutSec(params))

// Two slashes in sequence give a folder with an empty name.
internal fun objectFolder(prefix: String, path: String) =
    ObjectFolder(path.removePrefix(prefix).removeSuffix(DELIMITER).ifEmpty { DELIMITER }, path)

internal fun listPrefix(params: JsonNode): String = params.get("prefix")?.takeIf { it.isTextual }?.asText().orEmpty()

/** The start of the keys in a list: the open folder and the start of a name in it. */
internal fun searchPrefix(params: JsonNode): String =
    listPrefix(params) + params.get("startsWith")?.takeIf { it.isTextual }?.asText().orEmpty()

internal fun folderPrefix(params: JsonNode): String {
    val prefix = params.requireText("prefix")
    // An empty prefix selects all objects, and "data" also selects "database/".
    if (!prefix.endsWith(DELIMITER)) throw InvalidParamsException("prefix must not be empty and must end with $DELIMITER")
    return prefix
}

// Without a key, the path of a request is the path of the bucket itself.
internal fun objectKey(params: JsonNode): String =
    params.requireText("key").ifEmpty { throw InvalidParamsException("key must not be empty") }

internal fun newFolderKey(params: JsonNode): String {
    val key = objectKey(params)
    if (!key.endsWith(DELIMITER)) throw InvalidParamsException("key must end with $DELIMITER")
    return key
}

internal fun renameDestination(params: JsonNode, key: String): String {
    val destination = params.requireText("destination")
    if (destination.isEmpty() || destination == key) throw InvalidParamsException("destination must be a new key")
    return destination
}

internal fun contentType(file: Path): String = RequestBody.fromFile(file).contentType()

internal fun md5(file: Path): ByteArray {
    val digest = MessageDigest.getInstance("MD5")
    DigestInputStream(Files.newInputStream(file), digest).use { it.transferTo(OutputStream.nullOutputStream()) }
    return digest.digest()
}

internal fun possibleOwnUpload(key: String, cause: Throwable) = RuntimeException(
    "$key already exists. The app cannot read it, so it is possible that it comes from this upload.", cause)

internal fun possibleOwnRename(key: String, destination: String, cause: Throwable) = RuntimeException(
    "$destination already exists. It is possible that it comes from this rename. The old object $key is unchanged.", cause)

internal fun alreadyExists(key: String, cause: Throwable? = null) = RuntimeException("$key already exists.", cause)

internal fun oldObjectStays(key: String, destination: String) = "The copy $destination is complete, but the old object $key"
