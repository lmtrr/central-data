package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import net.schmizz.sshj.sftp.SFTPException
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.nio.file.Files
import net.schmizz.sshj.sftp.RemoteFile as SftpFile

// Each SFTP server must accept this size.
internal const val PACKET_BYTES = 32 * 1024
// A folder transfer sends 4 files at the same time. On a slow connection, each answer must still arrive before the time limit.
internal const val PARALLEL_PACKETS = 32

internal fun readRange(file: SftpFile, offset: Long, length: Long): ByteArray =
    ByteArrayOutputStream().also { copyRange(file, it, offset, length) }.toByteArray()

/** Copies [length] bytes, or less when the file ends before that. */
private fun copyRange(file: SftpFile, target: OutputStream, offset: Long, length: Long) {
    val input = file.ReadAheadRemoteFileInputStream(PARALLEL_PACKETS, offset, length)
    val buffer = ByteArray(PACKET_BYTES)
    var left = length
    while (left > 0) {
        val count = input.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
        if (count < 0) return
        target.write(buffer, 0, count)
        left -= count
    }
}

internal fun previewSftpFile(engine: SftpEngine, path: String, params: JsonNode, mapper: ObjectMapper, limits: PreviewLimits): JsonNode {
    val name = path.substringAfterLast('/')
    val format = previewFormat(name)
    val size = requireRegularSftpFile(engine, path).size
    return engine.open(path).use { file ->
        val remote = RemoteFile(name, size, limits) { offset, length -> readRange(file, offset, length.toLong()) }
        previewStoredFile(format, remote, params, mapper) { save(file, size, it, Transfer()) }
    }
}

internal fun downloadSftpFile(engine: SftpEngine, path: String, dest: LocalDestination, transfer: Transfer): Long {
    transfer.checkStop()
    val size = requireRegularSftpFile(engine, path).size
    return withSftpFile(engine.open(path)) { file -> save(file, size, dest, transfer) }
}

private fun save(file: SftpFile, size: Long, dest: LocalDestination, transfer: Transfer): Long = dest.save { temp ->
    transfer.total = size
    val input = transfer.counted(file.ReadAheadRemoteFileInputStream(PARALLEL_PACKETS, 0, Long.MAX_VALUE))
    Files.newOutputStream(temp).use { input.copyTo(it, PACKET_BYTES) }
    val received = Files.size(temp)
    if (received < size) throw incompleteFile(received, size)
    transfer.checkStop()
}

/** Closes [file], but not after a connection failure. The close would then wait for one more timeout. */
internal fun <T> withSftpFile(file: SftpFile, action: (SftpFile) -> T): T {
    try {
        return action(file).also { file.close() }
    } catch (e: Throwable) {
        val isConnected = (e as? SFTPException)?.isConnectionFailure != true
        if (isConnected) runCatching { file.close() }
        throw e
    }
}
