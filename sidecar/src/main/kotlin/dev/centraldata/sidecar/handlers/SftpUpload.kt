package dev.centraldata.sidecar.handlers

import net.schmizz.sshj.sftp.FileAttributes
import net.schmizz.sshj.sftp.FileMode
import net.schmizz.sshj.sftp.OpenMode
import net.schmizz.sshj.sftp.RenameFlags
import net.schmizz.sshj.sftp.SFTPException
import java.nio.file.Files
import java.nio.file.Path
import java.util.EnumSet

internal fun withTemporaryFile(e: Exception, temp: String, transfer: Transfer): Exception {
    if (transfer.isStopped) return transferStopped("$TRANSFER_STOPPED_MESSAGE\n${temporaryFileStays(temp)}")
    return RuntimeException("${e.message}\n${temporaryFileStays(temp)}", e)
}

/** Removes the file, and gives false when it stays. */
internal fun removeSftpFile(engine: SftpEngine, path: String): Boolean {
    try {
        engine.remove(path)
        return true
    } catch (e: SFTPException) {
        if (e.isConnectionFailure) throw e
        return existingSftpFile(path, engine::lstat) == null
    }
}

private fun isConnectionFailure(e: Exception): Boolean =
    (e as? SFTPException ?: e.cause as? SFTPException)?.isConnectionFailure == true

/** Gives the temporary file to [onLeftover] when it can still be on the server after a failure. */
internal fun uploadSftpFile(engine: SftpEngine, path: String, source: Path, overwrite: Boolean, transfer: Transfer,
                            onLeftover: (String) -> Unit): Long {
    transfer.checkStop()
    if (!overwrite) refuseExisting(engine, path)
    val isLink = existingSftpFile(path, engine::lstat)?.type == FileMode.Type.SYMLINK
    val target = if (isLink) engine.canonicalize(path) else path
    val old = existingSftpFile(target, engine::stat)?.also { checkRegularFile(path, sftpTypeName(it.type)) }
    val temp = tempSibling(target)
    // The new file must not be open to more users than the old file, also during the transfer.
    val attributes = old?.let { permissionOnly(it.mode.permissionsMask) } ?: FileAttributes.EMPTY
    try {
        val bytes = write(engine, temp, attributes, source, transfer)
        transfer.refuseStop()
        if (old == null) {
            engine.rename(temp, target, emptySet())
            return bytes
        }
        // The umask of the server can remove bits from a new file.
        engine.setAttributes(temp, attributes)
        replace(engine, temp, target)
        return bytes
    } catch (e: Exception) {
        val isRemoved = !isConnectionFailure(e) && runCatching { removeSftpFile(engine, temp) }.getOrDefault(false)
        if (!isRemoved) onLeftover(temp)
        throw e
    }
}

private fun write(engine: SftpEngine, path: String, attributes: FileAttributes, source: Path,
                  transfer: Transfer): Long {
    transfer.total = Files.size(source)
    return withSftpFile(engine.open(path, EnumSet.of(OpenMode.WRITE, OpenMode.CREAT, OpenMode.EXCL), attributes)) { file ->
        val output = file.RemoteFileOutputStream(0, PARALLEL_PACKETS)
        val bytes = Files.newInputStream(source).use { transfer.counted(it).copyTo(output, PACKET_BYTES) }
        output.flush()
        bytes
    }
}

private fun replace(engine: SftpEngine, source: String, target: String) {
    if (engine.supportsServerExtension("posix-rename", "openssh.com")) {
        return engine.rename(source, target, EnumSet.of(RenameFlags.OVERWRITE))
    }
    replaceWithBackup(engine, source, target)
}

private fun replaceWithBackup(engine: SftpEngine, source: String, target: String) {
    val backup = tempSibling(target)
    try {
        engine.rename(target, backup, emptySet())
    } catch (e: SFTPException) {
        // The server can do the rename and lose the connection before its answer arrives.
        throw if (e.isConnectionFailure) unrestored(target, backup, e, e) else e
    }
    try {
        engine.rename(source, target, emptySet())
    } catch (e: SFTPException) {
        restore(engine, backup, target, e)
        throw e
    }
    // The new file is complete, so a backup that stays is not a failure of the upload.
    runCatching { engine.remove(backup) }
}

private fun restore(engine: SftpEngine, backup: String, target: String, reason: SFTPException) = try {
    engine.rename(backup, target, emptySet())
} catch (e: SFTPException) {
    throw unrestored(target, backup, reason, e)
}

/** This is not an SFTPException, because the message for a lost connection does not have the path of the backup. */
private fun unrestored(target: String, backup: String, reason: SFTPException, cause: SFTPException) = RuntimeException(
    "Could not replace $target: ${sftpReason(reason)}. If $target does not have its old content, look for it in $backup.", cause)
