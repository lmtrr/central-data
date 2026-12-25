package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import java.net.http.HttpRequest
import java.nio.file.Files
import java.nio.file.Path

internal fun uploadSource(params: JsonNode): Path {
    val source = Path.of(params.requireText("source"))
    if (Files.isDirectory(source)) {
        throw RuntimeException("\"${source.fileName}\" is a folder. Only files can be uploaded.")
    }
    if (!Files.isRegularFile(source)) throw InvalidParamsException("File not found: $source")
    return source
}

/** Writes to a temporary file in the folder of the target. Thus a stop or a failure does not change the target. */
class HdfsUploadHandler(
    mapper: ObjectMapper,
    private val transfers: Transfers = Transfers(mapper),
    private val failoverWait: FailoverWait = FailoverWait(),
) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val source = uploadSource(params)
        val path = fsPath(params).trimEnd('/')
        refuseRoot(path)
        val overwrite = params.get("overwrite")?.asBoolean() == true
        transfers.run(params) { transfer ->
            val old = transfer.interruptible { replacedFile(params, path, overwrite) }
            upload(params, source, path, overwrite, old, transfer)
        }
        return mapper.createObjectNode().put("bytes", Files.size(source))
    }

    private fun upload(params: JsonNode, source: Path, path: String, overwrite: Boolean, old: JsonNode?, transfer: Transfer) {
        val temp = tempSibling(path)
        // The new file must not be open to more users than the old file, also during the transfer.
        val permission = old?.let(::createPermission)?.let { "&permission=$it" }.orEmpty()
        val target = transfer.interruptible {
            dataUrl(params, "&overwrite=false$permission", op = "CREATE", method = "PUT", path = temp)
        }
        try {
            transfer.interruptible { write(params, source, target, transfer) }
            transfer.refuseStop()
            moveToTarget(params, temp, path, overwrite, transfer)
        } catch (e: UncheckedRenameException) {
            throw e
        } catch (e: Exception) {
            val isRemoved = removeTemporary(params, temp, transfer)
            val error = if (transfer.isStopped) transferStopped() else withoutRepeat(e)
            if (isRemoved) throw error
            val message = "${error.message}\n${temporaryFileStays(temp)}"
            throw if (transfer.isStopped) transferStopped(message) else RuntimeException(message, e)
        }
    }

    // The cluster can have the file now, so the upload must not start again on the second NameNode.
    private fun withoutRepeat(e: Exception): Exception =
        if (e is ServerUnavailableException) RuntimeException(e.message, e) else e

    private fun write(params: JsonNode, source: Path, target: String, transfer: Transfer) {
        val response = bytes(params, target, "PUT", body(source, transfer))
        if (response.statusCode() !in 200..299) throw failure(params, response)
    }

    private fun body(source: Path, transfer: Transfer): HttpRequest.BodyPublisher {
        val size = Files.size(source)
        transfer.total = size
        // fromPublisher does not accept the length 0.
        if (size == 0L) return HttpRequest.BodyPublishers.ofFile(source)
        val stream = HttpRequest.BodyPublishers.ofInputStream { transfer.counted(Files.newInputStream(source)) }
        return HttpRequest.BodyPublishers.fromPublisher(stream, size)
    }

    /** Gives the status of the old file, or null when nothing exists at [path]. */
    private fun replacedFile(params: JsonNode, path: String, overwrite: Boolean): JsonNode? {
        val old = status(params, path) ?: return null
        // A rename to a folder moves the file into this folder.
        if (old.path("type").asText() == DIRECTORY) throw RuntimeException("$path is a folder and not a file.")
        if (!overwrite) throw RuntimeException("$path already exists.")
        return old
    }

    /** The text of the server has no zeros at the start, and it can have more bits, for example for an ACL. */
    private fun permissionBits(status: JsonNode): Int? =
        status.path("permission").asText().toIntOrNull(OCTAL)?.let { it and PERMISSION_BITS }

    private fun octalPermission(status: JsonNode): String? = permissionBits(status)?.let(::permissionText)

    private fun hasAcl(status: JsonNode): Boolean = status.path("aclBit").asBoolean()

    /**
     * The group bits can be the mask of an ACL, also of the default ACL that the folder gives to the new file. An ACL can
     * refuse a user that the other bits permit. Thus only the owner can open the new file during the transfer.
     */
    private fun createPermission(old: JsonNode): String? =
        permissionBits(old)?.let { permissionText(it and GROUP_AND_OTHER_BITS.inv()) }

    private fun keepAccess(params: JsonNode, temp: String, path: String, old: JsonNode) {
        if (hasAcl(old)) return keepAcl(params, temp, path)
        keepPermission(params, temp, path, old)
    }

    private fun keepAcl(params: JsonNode, temp: String, path: String) {
        try {
            setAcl(params, temp, aclSpec(params, path))
        } catch (e: Exception) {
            throw RuntimeException(
                "The app could not give the new file the ACL of $path, so the old file stays. ${e.message}", e)
        }
    }

    /** The entries of the server do not include the owner, the mask, and the other users. SETACL needs all of them. */
    private fun aclSpec(params: JsonNode, path: String): String {
        val acl = json(params, opUrl(params, "GETACLSTATUS", path = path)).path("AclStatus")
        val permission = permissionBits(acl) ?: throw UnreadableAnswerException()
        val mask = "mask::${symbolic(permission shr GROUP_SHIFT)}"
        return aclSpec(permission, acl.path("entries").map { it.asText() } + mask)
    }

    private fun aclSpec(permission: Int, groupEntries: List<String>): String {
        val owner = "user::${symbolic(permission shr OWNER_SHIFT)}"
        val other = "other::${symbolic(permission)}"
        return (listOf(owner) + groupEntries + other).joinToString(",")
    }

    /**
     * An ACL with only the three basic entries is the same as no ACL. REMOVEACL is not safe here: it gives the group the
     * permission from the default ACL of the folder until the next request.
     */
    private fun removeInheritedAcl(params: JsonNode, temp: String, old: JsonNode) {
        val permission = permissionBits(old) ?: return
        // A server with ACLs off refuses SETACL.
        if (status(params, temp)?.let(::hasAcl) != true) return
        setAcl(params, temp, aclSpec(permission, listOf("group::${symbolic(permission shr GROUP_SHIFT)}")))
    }

    /** Gives the text of the last three bits, for example "rw-". */
    private fun symbolic(bits: Int): String =
        "rwx".mapIndexed { index, letter -> if (bits and (READ_BIT shr index) != 0) letter else '-' }.joinToString("")

    private fun setAcl(params: JsonNode, path: String, aclSpec: String) {
        // WebHDFS gives an answer without a body here.
        val response = bytes(params, opUrl(params, "SETACL", "&aclspec=${encode(aclSpec)}", path), "PUT")
        if (response.statusCode() !in 200..299) throw failure(params, response)
    }

    // The server can apply its umask to the permission of a new file.
    private fun keepPermission(params: JsonNode, temp: String, path: String, old: JsonNode) {
        val permission = octalPermission(old) ?: return
        try {
            removeInheritedAcl(params, temp, old)
            setPermission(params, temp, permission)
        } catch (e: Exception) {
            throw RuntimeException(
                "The app could not give the new file the permission $permission of $path, so the old file stays. ${e.message}", e)
        }
    }

    private fun moveToTarget(params: JsonNode, temp: String, path: String, overwrite: Boolean, transfer: Transfer) {
        val old = replacedFile(params, path, overwrite)
        if (old != null) {
            keepAccess(params, temp, path, old)
            if (renameOver(params, temp, path, transfer)) return
            // The rename also fails when a different program replaced the file with a folder. This folder must stay.
            replacedFile(params, path, overwrite)
            replaceWithBackup(params, temp, path, transfer)
            return
        }
        if (rename(params, temp, path, transfer)) return
        // The rename also fails when a different program created the target after the check.
        replacedFile(params, path, overwrite = false)
        throw renameFailure(temp, path)
    }

    private fun renameUrl(params: JsonNode, from: String, to: String, options: String = ""): String =
        opUrl(params, "RENAME", "&destination=${encode(to)}$options", from)

    private fun rename(params: JsonNode, from: String, to: String, transfer: Transfer): Boolean =
        sendRename(params, from, to) && staysAt(params, from, to, transfer)

    private fun staysAt(params: JsonNode, from: String, to: String, transfer: Transfer): Boolean {
        // The rename is complete, so a change of the NameNode after it is not a failure.
        val target = try {
            duringFailover(params, transfer) { onActiveServer(params) { status(it, to) } }
        } catch (e: Exception) {
            throw if (isUnanswered(e)) UncheckedRenameException(to, e) else e
        }
        if (target?.path("type")?.asText() != DIRECTORY) return true
        // A different program created a folder at the target after the check, so HDFS moved the file into this folder.
        onActiveServer(params) { sendRename(it, "$to/${from.substringAfterLast('/')}", from) }
        return false
    }

    private fun sendRename(params: JsonNode, from: String, to: String): Boolean =
        json(params, renameUrl(params, from, to), "PUT").path("boolean").asBoolean()

    private fun renameFailure(from: String, to: String) = RuntimeException("HDFS did not rename $from to $to.")

    /** Gives false when the server does not support this, for example HttpFS. */
    private fun renameOver(params: JsonNode, from: String, to: String, transfer: Transfer): Boolean {
        val response = bytes(params, renameUrl(params, from, to, "&renameoptions=OVERWRITE"), "PUT")
        // The NameNode gives no body after a success.
        val isRenamed = response.statusCode() in 200..299 && content(params, response).path("boolean").asBoolean(true)
        return isRenamed && staysAt(params, from, to, transfer)
    }

    private fun replaceWithBackup(params: JsonNode, temp: String, path: String, transfer: Transfer) {
        val backup = tempSibling(path)
        try {
            moveToBackup(params, path, backup, transfer)
            if (!rename(params, temp, path, transfer)) throw renameFailure(temp, path)
        } catch (e: UncheckedRenameException) {
            throw UncheckedRenameException(path, e.reason, " The old file is $backup.")
        } catch (e: Exception) {
            if (restore(params, backup, path, transfer)) throw e
            throw RuntimeException(
                "Could not replace $path: ${e.message} If $path does not have its old content, look for it in $backup.", e)
        }
        // The new file is complete, so a backup that stays is not a failure of the upload.
        runCatching { duringFailover(params, transfer) { deleteOnActiveServer(params, backup) } }
    }

    private fun moveToBackup(params: JsonNode, path: String, backup: String, transfer: Transfer) {
        val isMoved = try {
            rename(params, path, backup, transfer)
        } catch (e: UncheckedRenameException) {
            throw e.reason
        }
        if (!isMoved) throw renameFailure(path, backup)
    }

    /** Gives true also when the old file did not move to [backup]. */
    private fun restore(params: JsonNode, backup: String, path: String, transfer: Transfer): Boolean =
        runCatching {
            duringFailover(params, transfer) {
                onActiveServer(params) { status(it, backup) == null || rename(it, backup, path, transfer) }
            }
        }.getOrDefault(false)

    /** Repeats [step] until a server is active. A stop of the transfer ends the wait. */
    private fun <T> duringFailover(params: JsonNode, transfer: Transfer, step: () -> T): T {
        if (otherServer(params) == null) return step()
        val end = System.nanoTime() + failoverWait.limit.toNanos()
        while (true) {
            try {
                return step()
            } catch (e: Exception) {
                if (!isUnanswered(e) || System.nanoTime() + failoverWait.interval.toNanos() > end) throw e
            }
            transfer.interruptible { Thread.sleep(failoverWait.interval.toMillis()) }
        }
    }

    /** Gives false when nothing exists at [path]. */
    private fun delete(params: JsonNode, path: String): Boolean =
        json(params, opUrl(params, "DELETE", "&recursive=false", path), "DELETE").path("boolean").asBoolean()

    /** Gives false when nothing exists at [path]. That answer is final, so the second NameNode does not get the request. */
    private fun deleteOnActiveServer(params: JsonNode, path: String): Boolean =
        try {
            delete(params, path)
        } catch (e: Exception) {
            val other = otherServer(params) ?: throw e
            // Only this upload uses the name of the file, so it is safe to send the delete two times.
            runCatching { delete(other, path) }.getOrElse { throw if (isUnanswered(e)) it else e }
        }

    /** Gives false when the file stays. */
    private fun removeTemporary(params: JsonNode, temp: String, transfer: Transfer): Boolean {
        if (!transfer.isStopped) {
            val isRemoved = runCatching { duringFailover(params, transfer) { isGone(params, temp) } }.getOrDefault(false)
            if (isRemoved || !transfer.isStopped) return isRemoved
        }
        repeat(DELETE_ATTEMPTS_AFTER_STOP) { attempt ->
            if (attempt > 0) Thread.sleep(DELETE_INTERVAL_MS)
            if (runCatching { deleteOnActiveServer(params, temp) }.getOrDefault(false)) return true
        }
        return runCatching { isGone(params, temp) }.getOrDefault(false)
    }

    /** Deletes the file, and gives false when it stays. */
    private fun isGone(params: JsonNode, path: String): Boolean {
        val delete = runCatching { deleteOnActiveServer(params, path) }
        if (delete.getOrDefault(false)) return true
        // Without write permission, HDFS refuses the delete also when the file does not exist.
        if (onActiveServer(params) { status(it, path) } == null) return true
        delete.getOrThrow()
        return false
    }

    private class UncheckedRenameException(to: String, val reason: Exception, advice: String = "") : RuntimeException(
        "The app renamed the file to $to, but it could not check the result. ${reason.message}$advice", reason)

    private companion object {
        // A DataNode can create the file a short time after a stop ended the request.
        const val DELETE_ATTEMPTS_AFTER_STOP = 6
        // The nine permissions and the sticky bit. WebHDFS refuses a value with more bits.
        const val PERMISSION_BITS = 0b1_111_111_111
        const val GROUP_AND_OTHER_BITS = 0b111_111
        const val OWNER_SHIFT = 6
        const val GROUP_SHIFT = 3
        const val READ_BIT = 0b100
        const val DELETE_INTERVAL_MS = 200L
    }
}
