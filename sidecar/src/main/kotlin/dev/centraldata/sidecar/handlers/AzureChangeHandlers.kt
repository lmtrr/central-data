package dev.centraldata.sidecar.handlers

import com.azure.core.util.BinaryData
import com.azure.core.util.Context
import com.azure.storage.blob.BlobClient
import com.azure.storage.blob.models.BlobBeginCopySourceRequestConditions
import com.azure.storage.blob.models.BlobErrorCode
import com.azure.storage.blob.models.BlobHttpHeaders
import com.azure.storage.blob.models.BlobProperties
import com.azure.storage.blob.models.BlobRequestConditions
import com.azure.storage.blob.models.BlockListType
import com.azure.storage.blob.models.CopyStatusType
import com.azure.storage.blob.options.BlobBeginCopyOptions
import com.azure.storage.blob.options.BlockBlobCommitBlockListOptions
import com.azure.storage.blob.options.BlockBlobSimpleUploadOptions
import com.azure.storage.blob.options.BlockBlobStageBlockOptions
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.RpcHandler
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Files
import java.nio.file.Path
import java.security.DigestInputStream
import java.security.MessageDigest
import java.time.Duration
import java.util.Base64
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

private const val ANY_VERSION = "*"
private val COPY_POLL_INTERVAL = Duration.ofMillis(500)
private val BLOB_EXISTS = setOf(BlobErrorCode.BLOB_ALREADY_EXISTS, BlobErrorCode.CONDITION_NOT_MET, BlobErrorCode.TARGET_CONDITION_NOT_MET,
    BlobErrorCode.PENDING_COPY_OPERATION)

private fun newBlobOnly() = BlobRequestConditions().setIfNoneMatch(ANY_VERSION)

/**
 * Azure itself refuses a blob that exists, so no different program can make it between a check and the change.
 * After a lost answer the SDK sends the request again, and then Azure refuses the blob of the first request.
 * [onConflict] can find such a blob and give its result.
 */
private fun <T> refuseExisting(key: String, onConflict: (AzureException) -> T = { throw alreadyExists(key, it) }, change: () -> T): T = try {
    change()
} catch (e: AzureException) {
    if (e.code !in BLOB_EXISTS) throw e
    onConflict(e)
}

/** Deletes a blob. A blob that is gone already is not a failure. */
private fun AzureAccess.delete(key: String, etag: String? = null) {
    try {
        call { blob(key).deleteWithResponse(null, BlobRequestConditions().setIfMatch(quoted(etag)), null, Context.NONE) }
    } catch (e: AzureException) {
        if (e.code != BlobErrorCode.BLOB_NOT_FOUND) throw e
    }
}

class AzureUploadHandler(
    private val mapper: ObjectMapper,
    private val transfers: Transfers = Transfers(mapper),
    private val blocksThreshold: Long = S3UploadHandler.MULTIPART_THRESHOLD,
    private val minBlockBytes: Long = S3UploadHandler.MIN_PART_BYTES,
    private val retryDelay: Duration = LONG_RETRY_DELAY,
) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val overwrite = params.get("overwrite")?.asBoolean() == true
        val key = objectKey(params)
        val source = uploadSource(params)
        val size = Files.size(source)
        transfers.run(params) { transfer ->
            transfer.total = size
            withAzure(params, limit = null, longRetry(retryDelay)) { azure ->
                if (size > blocksThreshold) uploadInBlocks(azure, key, source, size, overwrite, transfer)
                else transfer.interruptible { uploadAtOnce(azure, key, source, size, overwrite) }
            }
        }
        return mapper.createObjectNode().put("bytes", size)
    }

    private fun conditions(overwrite: Boolean) = if (overwrite) null else newBlobOnly()

    private fun headers(source: Path) = BlobHttpHeaders().setContentType(contentType(source))

    private fun uploadAtOnce(azure: AzureAccess, key: String, source: Path, size: Long, overwrite: Boolean) {
        val options = BlockBlobSimpleUploadOptions(BinaryData.fromFile(source)).setHeaders(headers(source))
            .setRequestConditions(conditions(overwrite))
        create(key, overwrite, isOwn = { hasContent(azure, key, source, size) }) {
            azure.call { azure.blob(key).blockBlobClient.uploadWithResponse(options, null, Context.NONE) }
        }
    }

    private fun create(key: String, overwrite: Boolean, isOwn: () -> Boolean, change: () -> Unit) {
        if (overwrite) return change()
        refuseExisting(key, onConflict = { conflict ->
            val own = try {
                isOwn()
            } catch (e: AzureException) {
                throw RuntimeException("$key already exists. The app cannot read it, so it is possible that it comes from this upload.", e)
            }
            if (!own) throw alreadyExists(key, conflict)
        }, change)
    }

    // A blob of a different program with the same content is the same result for the user.
    private fun hasContent(azure: AzureAccess, key: String, source: Path, size: Long): Boolean {
        val blob = azure.call { azure.blob(key).properties }
        return blob.blobSize == size && blob.contentMd5.contentEquals(md5(source))
    }

    private fun md5(file: Path): ByteArray {
        val digest = MessageDigest.getInstance("MD5")
        DigestInputStream(Files.newInputStream(file), digest).use { it.transferTo(OutputStream.nullOutputStream()) }
        return digest.digest()
    }

    // The block IDs are random, so only this upload can have them.
    private fun hasBlocks(azure: AzureAccess, key: String, ids: List<String>): Boolean =
        azure.call { azure.blob(key).blockBlobClient.listBlocks(BlockListType.COMMITTED) }.committedBlocks.map { it.name } == ids

    /** The old blob stays until the commit. Azure deletes the blocks of an upload without a commit after one week. */
    private fun uploadInBlocks(azure: AzureAccess, key: String, source: Path, size: Long, overwrite: Boolean, transfer: Transfer) {
        val blocks = transfer.interruptible {
            if (!overwrite && azure.call { azure.blob(key).exists() }) throw alreadyExists(key)
            sendBlocks(azure, key, source, size, transfer)
        }
        transfer.checkStop()
        val options = BlockBlobCommitBlockListOptions(blocks).setHeaders(headers(source)).setRequestConditions(conditions(overwrite))
        // A stop does not interrupt this request, because the server can make the blob before its answer arrives.
        create(key, overwrite, isOwn = { hasBlocks(azure, key, blocks) }) {
            azure.call { azure.blob(key).blockBlobClient.commitBlockListWithResponse(options, null, Context.NONE) }
        }
    }

    private fun sendBlocks(azure: AzureAccess, key: String, source: Path, size: Long, transfer: Transfer): List<String> {
        val client = azure.blob(key).blockBlobClient
        val blockBytes = maxOf(minBlockBytes, Math.ceilDiv(size, MAX_BLOCKS))
        // Two uploads to the same key at the same time must not mix their blocks.
        val upload = UUID.randomUUID()
        return (0 until size step blockBytes).mapIndexed { index, offset ->
            val length = minOf(blockBytes, size - offset)
            val id = Base64.getEncoder().encodeToString("$upload-%05d".format(index).toByteArray())
            val block = BlockBlobStageBlockOptions(id, BinaryData.fromFile(source, offset, length))
            azure.call { client.stageBlockWithResponse(block, null, Context.NONE) }
            transfer.progress(offset + length)
            id
        }
    }

    companion object {
        const val MAX_BLOCKS = 50_000L
    }
}

class AzureMkdirHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = newFolderKey(params)
        val options = BlockBlobSimpleUploadOptions(BinaryData.fromBytes(ByteArray(0))).setRequestConditions(newBlobOnly())
        withAzure(params, metadataLimit(params)) { azure ->
            refuseExisting(key, onConflict = { if (!isOwnFolder(azure, key)) throw alreadyExists(key, it) }) {
                azure.call { azure.blob(key).blockBlobClient.uploadWithResponse(options, null, Context.NONE) }
            }
        }
        return mapper.createObjectNode()
    }

    // Only a retry can find the blob of this request. An empty blob of a different program is the same result for the user.
    private fun isOwnFolder(azure: AzureAccess, key: String): Boolean {
        if (azure.requestCount == 1) return false
        try {
            return azure.call { azure.blob(key).properties }.blobSize == 0L
        } catch (e: AzureException) {
            throw RuntimeException("$key already exists. The app cannot read it, so it is possible that it comes from this request.", e)
        }
    }
}

/** The Blob API has no rename. The server copies the blob, and then the app deletes the old one. */
class AzureRenameHandler(private val mapper: ObjectMapper, private val retryDelay: Duration = LONG_RETRY_DELAY) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = objectKey(params)
        val destination = renameDestination(params, key)
        // The server can need a long time to copy a large blob.
        withAzure(params, limit = null, longRetry(retryDelay)) { azure ->
            val source = azure.blob(key)
            val properties = azure.call { source.properties }
            val copyId = refuseExisting(destination, onConflict = { throw conflictError(azure, source, destination, it) }) {
                startCopy(azure, source, properties, destination)
            }
            waitForCopy(azure, key, destination, copyId)
            deleteSource(azure, key, destination, properties.eTag)
        }
        return mapper.createObjectNode()
    }

    private fun startCopy(azure: AzureAccess, source: BlobClient, properties: BlobProperties, destination: String): String? {
        val key = source.blobName
        val sourceUrl = listOfNotNull(source.blobUrl, azure.login.sas).joinToString("?")
        val options = BlobBeginCopyOptions(sourceUrl)
            .setSourceRequestConditions(BlobBeginCopySourceRequestConditions().setIfMatch(quoted(properties.eTag)))
            .setDestinationRequestConditions(newBlobOnly())
            // Azure does not copy the tier and the tags. An inferred tier is only the default of the account.
            .setTier(properties.accessTier.takeIf { properties.isAccessTierInferred != true })
            .setTags(if ((properties.tagCount ?: 0L) > 0L) azure.call { source.tags } else null)
        try {
            azure.call { azure.blob(destination).beginCopy(options) }
            return azure.startedCopyId
        } catch (e: AzureException) {
            if (e.code != BlobErrorCode.SOURCE_CONDITION_NOT_MET) throw e
            throw RuntimeException("A different program changed $key during the rename. The old object stays. Try again.", e)
        }
    }

    /**
     * After a lost answer, [destination] can be the copy of this rename. But it can also be a copy of an old version of
     * [source], and nothing shows the difference. So the rename must not continue and delete the source.
     */
    private fun conflictError(azure: AzureAccess, source: BlobClient, destination: String, conflict: AzureException): RuntimeException {
        val doubt = "$destination already exists. It is possible that it comes from this rename. The old object ${source.blobName} is unchanged."
        val target = try {
            azure.call { azure.blob(destination).properties }
        } catch (e: AzureException) {
            return RuntimeException(doubt, e)
        }
        if (target.copySource?.let { isSameBlob(it, source.blobUrl) } != true) return alreadyExists(destination, conflict)
        return RuntimeException(doubt, conflict)
    }

    // The server can escape different characters, and it can remove the SAS token.
    private fun isSameBlob(url: String, other: String): Boolean {
        val (first, second) = listOf(url, other).map { runCatching { URI(it.substringBefore('?')) }.getOrNull() ?: return false }
        return first.authority == second.authority && first.path == second.path
    }

    // The poller of the SDK hides the reason when it cannot read the state of the copy.
    private fun waitForCopy(azure: AzureAccess, key: String, destination: String, copyId: String?) {
        while (true) {
            val copy = try {
                azure.call { azure.blob(destination).properties }
            } catch (e: AzureException) {
                throw RuntimeException("The app cannot read the state of the copy $destination, so the old object $key stays. ${e.message}", e)
            }
            if (copyId == null || copy.copyId != copyId) {
                throw RuntimeException("A different program changed $destination during the rename. The old object $key stays.")
            }
            if (copy.copyStatus == CopyStatusType.SUCCESS) return
            if (copy.copyStatus != CopyStatusType.PENDING) {
                val reason = copy.copyStatusDescription?.let { " (${azure.login.hideSecret(it)})" }.orEmpty()
                throw RuntimeException("The copy $destination is not complete$reason. The old object $key stays. " +
                    "Delete $destination before you try again.")
            }
            Thread.sleep(COPY_POLL_INTERVAL)
        }
    }

    /** Deletes the old blob only when it is still the version with [etag], which the copy has. */
    private fun deleteSource(azure: AzureAccess, key: String, destination: String, etag: String) {
        val stays = oldObjectStays(key, destination)
        try {
            azure.delete(key, etag)
        } catch (e: AzureException) {
            if (e.code == BlobErrorCode.CONDITION_NOT_MET) throw RuntimeException("$stays changed in that time and stays.", e)
            throw RuntimeException("$stays stays. ${e.message}", e)
        }
    }
}

class AzureDeleteHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = objectKey(params)
        withAzure(params, metadataLimit(params)) { it.delete(key) }
        return mapper.createObjectNode()
    }
}

class AzureDeleteFolderHandler(
    private val mapper: ObjectMapper,
    private val transfers: Transfers = Transfers(mapper),
    private val retryDelay: Duration = LONG_RETRY_DELAY,
) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val prefix = folderPrefix(params)
        // The limit applies to each request with its retries, not to the full operation.
        val limit = metadataLimit(params) + LONG_RETRY_WAITS
        val deleted = transfers.runDelete(params) { transfer ->
            withAzure(params, limit, longRetry(retryDelay)) { FolderDelete(it, prefix, transfer).run() }
        }
        return mapper.createObjectNode().put("deleted", deleted)
    }
}

private class FolderDelete(private val azure: AzureAccess, private val prefix: String, private val transfer: Transfer) {
    private class Failure(val key: String, val cause: RuntimeException)

    private val deleted = AtomicLong()
    private val failure = AtomicReference<Failure>()

    fun run(): Long {
        // A failure here must come before the first delete.
        val markers = ownMarker().toMutableList()
        var token: String? = null
        do {
            val page = azure.page(prefix, token)
            val (folders, blobs) = page.items.partition { isFolderMarker(it.metadata) }
            markers += folders.map { it.name }
            // Without more blobs and markers the delete is complete, so a stop has no effect.
            if (blobs.isNotEmpty() || markers.isNotEmpty()) checkStop()
            deleteBlobs(blobs.map { it.name })
            token = page.nextToken
        } while (token != null)
        // Azure refuses to delete a folder marker while the folder has content.
        for (marker in markers.sortedByDescending { it.length }) {
            checkStop()
            delete(marker)
            stopAfterFailure()
        }
        return deleted.get()
    }

    // One request deletes only one blob.
    private fun deleteBlobs(keys: List<String>) {
        if (keys.isEmpty()) return
        val deletedBefore = deleted.get()
        Executors.newFixedThreadPool(minOf(keys.size, DELETE_THREADS)).use { pool ->
            pool.invokeAll(keys.map { key ->
                Callable { if (failure.get() == null && !transfer.isStopped && delete(key)) transfer.progress(deleted.incrementAndGet()) }
            })
        }
        stopAfterFailure()
        if (deleted.get() < deletedBefore + keys.size) throw deleteStopped(deleted.get())
    }

    private fun checkStop() {
        if (transfer.isStopped) throw deleteStopped(deleted.get())
    }

    private fun delete(key: String): Boolean = try {
        azure.delete(key)
        true
    } catch (e: RuntimeException) {
        failure.compareAndSet(null, Failure(key, e))
        false
    }

    private fun stopAfterFailure() {
        val first = failure.get() ?: return
        throw RuntimeException("The delete stopped after $deleted objects. ${first.key}: ${first.cause.message}", first.cause)
    }

    // The marker of the folder itself has no slash at the end, so the list of its content does not have it.
    private fun ownMarker(): List<String> {
        val key = prefix.removeSuffix(DELIMITER).ifEmpty { return emptyList() }
        try {
            val metadata = azure.call { azure.blob(key).properties }.metadata
            return if (isFolderMarker(metadata)) listOf(key) else emptyList()
        } catch (e: AzureException) {
            if (e.code == BlobErrorCode.BLOB_NOT_FOUND) return emptyList()
            // A SAS token can give the permission to list and to delete, but not to read.
            if (e.status != HttpURLConnection.HTTP_FORBIDDEN) throw e
            return listedMarker(key)
        }
    }

    // The list is in the order of the names, so a blob with exactly this name is in the first page that has a blob.
    private fun listedMarker(key: String): List<String> =
        readPages(null, PAGES_TIME_LIMIT, { it.items.isNotEmpty() }) { azure.page(key, it) }.last().items
            .filter { it.name == key && isFolderMarker(it.metadata) }.map { it.name }

    companion object {
        const val DELETE_THREADS = 8
    }
}
