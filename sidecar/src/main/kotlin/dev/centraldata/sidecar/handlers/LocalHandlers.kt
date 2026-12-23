package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import java.io.IOException
import java.nio.channels.Channels
import java.nio.file.AccessDeniedException
import java.nio.file.DirectoryIteratorException
import java.nio.file.FileSystemException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.NoSuchFileException
import java.nio.file.NotDirectoryException
import java.nio.file.Path
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.PosixFileAttributes

private const val PERMISSION_BITS = 0xFFF
private const val PRIVACY_REFUSAL = "Operation not permitted"
private val HOME_PREFIX = Regex("^~(?=/|$)")

internal fun registerLocal(dispatcher: Dispatcher, mapper: ObjectMapper,
                           home: Path = Path.of(System.getProperty("user.home")),
                           limits: PreviewLimits = PreviewLimits()) {
    fun register(method: String, call: (JsonNode) -> Any) = dispatcher.register(method, RpcHandler { params ->
        requireNotNull(params) { "params are required" }
        mapper.valueToTree(call(params))
    })

    // A read can wait for a network volume or for a file that is only in iCloud.
    fun registerRead(method: String, call: (Path, JsonNode) -> Any) = register(method) { params ->
        val path = absolutePath(params, "path")
        withDeadline(limits.time, "Could not read $path in ${limits.time.seconds} s.") {
            explainLocal("read", path) {
                checkRegularFile(path, typeName(Files.readAttributes(Path.of(path), BasicFileAttributes::class.java)))
                call(Path.of(path), params)
            }
        }
    }

    register("local.home") { params -> mapOf("path" to startFolder(params.get("folder")?.textValue(), home)) }
    register("local.list") { params ->
        val path = absolutePath(params, "path")
        explainLocal("list", path) { listFolder(Path.of(path)) }
    }
    registerRead("local.read") { path, params -> readText(params) { offset, length -> readRange(path, offset, length) } }
    registerRead("local.preview") { path, params ->
        val format = previewFormat(path.fileName.toString())
        // Each format has a different error for a file that the app cannot open.
        Files.newByteChannel(path).close()
        val file = RemoteFile(path.fileName.toString(), Files.size(path), limits, { "Open $it in a different app" }) {
            offset, length -> readRange(path, offset, length.toLong())
        }
        if (file.size > limits.fileBytes) previewRanges(format, file, rowLimit(params), mapper)
        else format.preview(path.toFile(), rowLimit(params), mapper)
    }
}

private fun startFolder(folder: String?, home: Path): String {
    val text = folder?.trim()?.ifEmpty { null } ?: "~"
    val path = Path.of(HOME_PREFIX.replace(text) { home.toString() }).normalize()
    if (!path.isAbsolute) throw InvalidParamsException("The start folder must start with / or ~/")
    val attributes = explainLocal("open", path.toString()) { Files.readAttributes(path, BasicFileAttributes::class.java) }
    if (!attributes.isDirectory) throw InvalidParamsException("The start folder $path is not a folder.")
    return path.toString()
}

internal fun <T> explainLocal(action: String, path: String, call: () -> T): T = try {
    call()
} catch (e: DirectoryIteratorException) {
    throw localFailure(action, path, e.cause ?: e)
} catch (e: FileSystemException) {
    throw localFailure(action, path, e)
}

internal fun localFailure(action: String, path: String, e: Exception) =
    RuntimeException("Could not $action $path: ${localReason(e)}", e)

private fun localReason(e: Exception): String = when {
    e is NoSuchFileException -> "no such file or folder."
    e is NotDirectoryException -> "it is not a folder."
    e is AccessDeniedException -> "permission denied."
    // The JDK has no exception type for EPERM, and macOS gives this error for a folder that it protects.
    e is FileSystemException && e.reason == PRIVACY_REFUSAL ->
        "macOS refused the access. You can allow it in System Settings > Privacy & Security > Files and Folders. " +
            "Some folders need Full Disk Access."
    else -> "${(e as? FileSystemException)?.reason ?: e.message}."
}

private fun listFolder(folder: Path): List<FileEntry> =
    foldersFirst(Files.newDirectoryStream(folder).use { items -> items.mapNotNull(::entry) })

/** Gives null for an item that does not exist now. */
private fun entry(path: Path): FileEntry? = try {
    readEntry(path)
} catch (_: NoSuchFileException) {
    null
} catch (_: IOException) {
    FileEntry(path.fileName.toString(), path.toString(), OTHER)
}

private fun readEntry(path: Path): FileEntry {
    val own = Files.readAttributes(path, PosixFileAttributes::class.java, NOFOLLOW_LINKS)
    val content = if (own.isSymbolicLink) linkTarget(path) ?: own else own
    // The POSIX attributes do not have the setuid, setgid and sticky bits.
    val mode = Files.getAttribute(path, "unix:mode", NOFOLLOW_LINKS) as Int
    return FileEntry(
        pathSuffix = path.fileName.toString(),
        path = path.toString(),
        type = typeName(content),
        link = own.isSymbolicLink,
        length = content.size(),
        owner = own.owner().name,
        group = own.group().name,
        permission = permissionText(mode and PERMISSION_BITS),
        modificationTime = own.lastModifiedTime().toMillis(),
    )
}

/** Gives null for a link without a target that the app can read. */
internal fun linkTarget(link: Path): BasicFileAttributes? = try {
    Files.readAttributes(link, BasicFileAttributes::class.java)
} catch (_: IOException) {
    null
}

private fun typeName(attributes: BasicFileAttributes): String = when {
    attributes.isDirectory -> DIRECTORY
    attributes.isRegularFile -> FILE
    else -> OTHER
}

private fun readRange(file: Path, offset: Long, length: Long): ByteArray = Files.newByteChannel(file).use { channel ->
    channel.position(offset)
    Channels.newInputStream(channel).readNBytes(Math.toIntExact(length))
}
