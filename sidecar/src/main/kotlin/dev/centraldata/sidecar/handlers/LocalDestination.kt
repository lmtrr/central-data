package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import java.io.File
import java.io.IOException
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFileAttributeView
import java.text.Normalizer

private val NOT_FILE_NAMES = setOf("", ".", "..")

/** The folders of downloads that are not complete. A stop of the sidecar deletes them. */
class PartialFolders {
    private val folders = mutableSetOf<Path>()
    private var closed = false

    @Synchronized
    fun create(parent: Path): Path {
        if (closed) throw IOException("The app stops.")
        // Other users cannot open this folder, so the new file is not open to more users than the old file.
        return Files.createTempDirectory(parent, ".central-data-").also(folders::add)
    }

    @Synchronized
    fun delete(folder: Path) {
        folder.toFile().deleteRecursively()
        folders.remove(folder)
    }

    @Synchronized
    fun deleteAll() {
        closed = true
        folders.toList().forEach(::delete)
    }
}

private val partialFolders = PartialFolders().also { Runtime.getRuntime().addShutdownHook(Thread(it::deleteAll)) }

/** The local file of a download. With [isNew], the first [save] fails when an item with this name exists. */
class LocalDestination(
    val path: Path,
    private var isNew: Boolean = false,
    private val link: (Path, Path) -> Path = Files::createLink,
) {
    /** Keeps an old file until [write] has written the complete new file. Returns the size of the new file. */
    fun save(write: (temp: Path) -> Unit): Long {
        val folder = partialFolders.create(path.toAbsolutePath().parent)
        try {
            val temp = folder.resolve(path.fileName)
            write(temp)
            val size = Files.size(temp)
            if (isNew) addNew(temp) else replace(temp)
            // A download that lost its connection can run again. It must not refuse its own file.
            isNew = false
            return size
        } finally {
            partialFolders.delete(folder)
        }
    }

    private fun replace(temp: Path) {
        copyPermission(path, temp)
        Files.move(temp, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }

    // Files.move without REPLACE_EXISTING looks for the file first, so it can replace a file that appears after that.
    private fun addNew(temp: Path) {
        try {
            link(path, temp)
        } catch (e: FileAlreadyExistsException) {
            throw alreadyExists(path, e)
        } catch (_: IOException) {
            // Some file systems, for example exFAT, have no hard links.
            copyNew(temp)
        } catch (_: UnsupportedOperationException) {
            copyNew(temp)
        }
    }

    // The copy creates the file exclusively, so it never replaces a file.
    private fun copyNew(temp: Path) {
        try {
            Files.copy(temp, path)
        } catch (e: FileAlreadyExistsException) {
            throw alreadyExists(path, e)
        }
    }
}

private fun alreadyExists(path: Path, cause: Exception? = null) = RuntimeException("$path already exists.", cause)

private fun copyPermission(source: Path, target: Path) {
    if (!Files.isRegularFile(source)) return
    if (!Files.getFileStore(source).supportsFileAttributeView(PosixFileAttributeView::class.java)) return
    Files.setPosixFilePermissions(target, Files.getPosixFilePermissions(source))
}

/** Gives the local file `dest`, or the new file at `relativePath` in the local folder `folder`. */
internal fun downloadDestination(params: JsonNode): LocalDestination {
    if (params.has("folder")) return LocalDestination(newFileInFolder(params), isNew = true)
    val dest = Path.of(params.requireText("dest")).toAbsolutePath()
    if (Files.isDirectory(dest)) throw InvalidParamsException("The destination is a folder: $dest")
    if (!Files.isDirectory(dest.parent)) throw InvalidParamsException("The destination folder does not exist: ${dest.parent}")
    return LocalDestination(dest)
}

private fun newFileInFolder(params: JsonNode): Path {
    val names = relativePath(params)
    val folder = names.dropLast(1).fold(ensureFolder(localFolder(params.requireText("folder")))) { parent, name -> ensureFolder(parent.resolve(name)) }
    val dest = folder.resolve(names.last())
    // macOS ignores the case of names, so "a.csv" and "A.csv" of one remote folder are the same local file.
    if (Files.exists(dest, LinkOption.NOFOLLOW_LINKS)) throw alreadyExists(dest)
    return dest
}

/** The names come from a server, so they must not lead out of the local folder. */
private fun relativePath(params: JsonNode): List<String> {
    val names = params.get("relativePath")?.takeIf { path -> path.isArray && !path.isEmpty && path.all { it.isTextual } }
        ?: throw InvalidParamsException("Missing or invalid param: relativePath")
    return names.map { it.asText() }.onEach { name ->
        if (name in NOT_FILE_NAMES || name.any { it == '/' || it == '\u0000' }) {
            throw InvalidParamsException("\"$name\" is not a valid file name on this Mac.")
        }
    }
}

/** The last name of the folder can come from a server. A name such as ".." must not select a different folder. */
private fun localFolder(path: String): Path {
    val folder = Path.of(path)
    val parent = folder.parent
    if (!folder.isAbsolute || folder != folder.normalize() || parent == null) {
        throw InvalidParamsException("The folder is not valid: $folder")
    }
    if (!Files.isDirectory(parent)) throw InvalidParamsException("The destination folder does not exist: $parent")
    return folder
}

/** Refuses a link, because it can lead to a different place. */
private fun ensureFolder(folder: Path): Path {
    try {
        return Files.createDirectory(folder)
    } catch (_: FileAlreadyExistsException) {
        if (!Files.isDirectory(folder, LinkOption.NOFOLLOW_LINKS)) throw RuntimeException("$folder is not a folder.")
    }
    refuseOtherName(folder)
    return folder
}

/** macOS can ignore the case and the form of accents. Two remote folders must not become one local folder. */
private fun refuseOtherName(folder: Path) {
    val name = folder.fileName.toString()
    val stored = folder.toRealPath().fileName.toString()
    if (stored == name) return
    if (composed(stored) == composed(name) && !keepsName(folder.parent, name)) return
    throw RuntimeException("${folder.resolveSibling(stored)} and $folder are the same folder on this disk.")
}

private fun composed(name: String): String = Normalizer.normalize(name, Normalizer.Form.NFC)

/** Gives false when the file system of [parent] stores [name] in a different form. HFS+ and exFAT do this. */
private fun keepsName(parent: Path, name: String): Boolean {
    val probe = Files.createTempDirectory(parent, ".central-data-")
    try {
        Files.createDirectory(probe.resolve(name))
        // File.list() gives composed names, which can be different from the stored names.
        return Files.list(probe).use { items -> items.anyMatch { it.fileName.toString() == name } }
    } finally {
        probe.toFile().deleteRecursively()
    }
}

/** Creates the new local `folder`, or all `folders`. When one of them fails, none of them stays. */
internal fun createLocalFolders(params: JsonNode) {
    val folders = params.get("folders")?.map { localFolder(it.asText()) } ?: listOf(localFolder(params.requireText("folder")))
    val created = mutableListOf<Path>()
    try {
        folders.forEach { created.add(createNewFolder(it)) }
    } catch (e: Exception) {
        created.forEach { runCatching { Files.delete(it) } }
        throw e
    }
}

private fun createNewFolder(folder: Path): Path {
    try {
        return Files.createDirectory(folder)
    } catch (e: FileAlreadyExistsException) {
        throw alreadyExists(folder, e)
    }
}
