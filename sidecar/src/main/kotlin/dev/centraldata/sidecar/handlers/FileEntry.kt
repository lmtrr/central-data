package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText

internal const val FILE = "FILE"
/** An item without content that the app can read, for example a socket or a link without a target. */
internal const val OTHER = "OTHER"
internal const val OCTAL = 8
private const val MIN_PERMISSION_DIGITS = 3

data class FileEntry(
    val pathSuffix: String,
    val path: String,
    val type: String,
    val link: Boolean = false,
    val length: Long = 0,
    val owner: String? = null,
    val group: String? = null,
    val permission: String? = null,
    val modificationTime: Long? = null,
)

internal fun foldersFirst(entries: List<FileEntry>): List<FileEntry> =
    entries.sortedWith(compareBy({ it.type != DIRECTORY }, { it.pathSuffix.lowercase() }))

internal fun permissionText(permission: Int): String = permission.toString(OCTAL).padStart(MIN_PERMISSION_DIGITS, '0')

/** Gives a path without empty parts. A slash at the end makes the server follow a link, also for a delete. */
internal fun absolutePath(params: JsonNode, name: String): String {
    val path = params.requireText(name)
    if (!path.startsWith("/")) throw InvalidParamsException("$name must start with /")
    val parts = path.split('/').filter { it.isNotEmpty() }
    if (parts.any { it == "." || it == ".." }) throw InvalidParamsException("$name must not contain the parts . or ..")
    return "/" + parts.joinToString("/")
}

internal fun checkRegularFile(path: String, type: String) {
    if (type == DIRECTORY) throw RuntimeException("$path is a folder and not a file.")
    // An open of a FIFO waits until a different program opens it. On an SFTP server, that blocks all requests.
    if (type != FILE) throw RuntimeException("$path is not a regular file.")
}
