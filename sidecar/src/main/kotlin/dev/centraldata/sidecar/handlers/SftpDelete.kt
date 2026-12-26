package dev.centraldata.sidecar.handlers

import net.schmizz.sshj.sftp.FileMode
import net.schmizz.sshj.sftp.PacketType

// A stop waits for the answers of one batch.
internal const val DELETE_BATCH_FILES = 256

/** Removes a link and not its target. Something remains at each check of the stop, so a complete delete never fails. */
internal class SftpDelete(private val engine: SftpEngine, private val transfer: Transfer) {
    private var deleted = 0L

    /** A folder must be empty when [recursive] is false. */
    fun delete(path: String, recursive: Boolean) {
        checkStop()
        if (engine.lstat(path).type != FileMode.Type.DIRECTORY) {
            engine.remove(path)
            return count()
        }
        if (recursive) deleteChildren(path)
        checkStop()
        explainSftp("delete", path) { engine.removeDir(path) }
        count()
    }

    private fun deleteChildren(folder: String) {
        val (folders, files) = explainSftp("list", folder) { sftpChildren(engine, folder) }
            .partition { it.attributes.type == FileMode.Type.DIRECTORY }
        files.map { it.path }.chunked(DELETE_BATCH_FILES).forEach(::deleteFiles)
        folders.forEach { delete(it.path, recursive = true) }
    }

    private fun deleteFiles(paths: List<String>) {
        checkStop()
        paths.zip(engine.requestAll(PacketType.REMOVE, paths)).forEach { (path, promise) ->
            explainSftp("delete", path) { engine.answer(promise).ensureStatusPacketIsOK() }
            count()
        }
    }

    private fun count() = transfer.progress(++deleted)

    private fun checkStop() {
        if (transfer.isStopped) throw deleteStopped(deleted, "item")
    }
}
