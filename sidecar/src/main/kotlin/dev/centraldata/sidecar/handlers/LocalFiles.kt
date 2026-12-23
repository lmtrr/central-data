package dev.centraldata.sidecar.handlers

import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.nio.file.attribute.BasicFileAttributes
import java.util.Locale

// The drop of a home folder by mistake must not start a very large upload.
private const val MAX_UPLOAD_FILES = 10_000

// Finder creates this file in the folders that it shows.
private const val FINDER_FILE = ".DS_Store"

data class FolderFile(val path: String, val relativePath: List<String>, val size: Long)

/** The parents come before their children in [folders]. */
data class FolderFiles(val folders: List<List<String>>, val files: List<FolderFile>, val skipped: Int) {
    val folder = true
}

internal fun localFiles(source: Path): Any =
    if (Files.isDirectory(source)) filesOfFolder(source) else mapOf("folder" to false)

internal fun filesOfFolder(root: Path, maxFiles: Int = MAX_UPLOAD_FILES): FolderFiles {
    val folders = mutableListOf<List<String>>()
    val files = mutableListOf<FolderFile>()
    var skipped = 0

    fun visit(folder: Path, parents: List<String>) {
        val items = explainLocal("list", "$folder") { Files.newDirectoryStream(folder).use { it.sorted() } }
        for (item in items) {
            val name = item.fileName.toString()
            if (name == FINDER_FILE) continue
            val relativePath = parents + name
            val own = explainLocal("read", "$item") { Files.readAttributes(item, BasicFileAttributes::class.java, NOFOLLOW_LINKS) }
            if (own.isDirectory) {
                folders += relativePath
                visit(item, relativePath)
                continue
            }
            val content = if (own.isSymbolicLink) linkTarget(item) else own
            if (content?.isRegularFile != true) {
                skipped++
                continue
            }
            if (files.size == maxFiles) {
                throw RuntimeException("The folder $root has more than ${"%,d".format(Locale.US, maxFiles)} files. Upload smaller folders.")
            }
            files += FolderFile("$item", relativePath, content.size())
        }
    }

    visit(root, emptyList())
    return FolderFiles(folders, files, skipped)
}
