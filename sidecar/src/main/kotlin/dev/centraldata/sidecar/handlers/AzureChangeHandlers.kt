package dev.centraldata.sidecar.handlers

import com.azure.core.util.BinaryData
import com.azure.core.util.Context
import com.azure.storage.blob.BlobClient
import com.azure.storage.blob.models.BlobBeginCopySourceRequestConditions
import com.azure.storage.blob.models.BlobErrorCode
import com.azure.storage.blob.models.BlobHttpHeaders
import com.azure.storage.blob.models.BlobProperties
import com.azure.storage.blob.models.BlobRequestConditions
import com.azure.storage.blob.models.CopyStatusType
import com.azure.storage.blob.options.BlobBeginCopyOptions
import com.azure.storage.blob.options.BlockBlobCommitBlockListOptions
import com.azure.storage.blob.options.BlockBlobSimpleUploadOptions
import com.azure.storage.blob.options.BlockBlobStageBlockOptions
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.RpcHandler
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration
import java.util.Base64
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

private const val ANY_VERSION = "*"
private val COPY_POLL_INTERVAL = Duration.ofMillis(500)
private val BLOB_EXISTS = setOf(BlobErrorCode.BLOB_ALREADY_EXISTS, BlobErrorCode.CONDITION_NOT_MET, BlobErrorCode.TARGET_CONDITION_NOT_MET)

private fun newBlobOnly() = BlobRequestConditions().setIfNoneMatch(ANY_VERSION)

/** Azure itself refuses a blob that exists, so no different program can make it between a check and the change. */
private fun <T> refuseExisting(key: String, change: () -> T): T = try {
    change()
} catch (e: AzureException) {
    if (e.code !in BLOB_EXISTS) throw e
    throw alreadyExists(key, e)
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
) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val overwrite = params.get("overwrite")?.asBoolean() == true
        val key = objectKey(params)
        val source = uploadSource(params)
        val size = Files.size(source)
        transfers.run(params) { transfer ->
            transfer.total = size
            withAzure(params, limit = null) { azure ->
                val upload = {
                    if (size > blocksThreshold) uploadInBlocks(azure, key, source, size, overwrite, transfer)
                    else transfer.interruptible { uploadAtOnce(azure, key, source, overwrite) }
                }
                if (overwrite) upload() else refuseExisting(key, upload)
            }
        }
        return mapper.createObjectNode().put("bytes", size)
    }

    private fun conditions(overwrite: Boolean) = if (overwrite) null else newBlobOnly()

    private fun headers(source: Path) = BlobHttpHeaders().setContentType(contentType(source))

    private fun uploadAtOnce(azure: AzureAccess, key: String, source: Path, overwrite: Boolean) {
        val options = BlockBlobSimpleUploadOptions(BinaryData.fromFile(source)).setHeaders(headers(source))
            .setRequestConditions(conditions(overwrite))
        azure.call { azure.blob(key).blockBlobClient.uploadWithResponse(options, null, Context.NONE) }
    }

    /** The old blob stays until the commit. Azure deletes the blocks of an upload without a commit after one week. */
    private fun uploadInBlocks(azure: AzureAccess, key: String, source: Path, size: Long, overwrite: Boolean, transfer: Transfer) {
        val blocks = transfer.interruptible {
            if (!overwrite && azure.call { azure.blob(key).exists() }) throw alreadyExists(key)
            sendBlocks(azure, key, source, size, transfer)
        }
        transfer.checkStop()
        val options = BlockBlobCommitBlockListOptions(blocks).setHeaders(headers(source)).setRequestConditions(conditions(overwrite))
        // A stop does not interrupt this request, because the server can make the blob before its answer arrives.
        azure.call { azure.blob(key).blockBlobClient.commitBlockListWithResponse(options, null, Context.NONE) }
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
            refuseExisting(key) { azure.call { azure.blob(key).blockBlobClient.uploadWithResponse(options, null, Context.NONE) } }
        }
        return mapper.createObjectNode()
    }
}

/** The Blob API has no rename. The server copies the blob, and then the app deletes the old one. */
class AzureRenameHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = objectKey(params)
        val destination = renameDestination(params, key)
        // The server can need a long time to copy a large blob.
        withAzure(params, limit = null) { azure ->
            val source = azure.blob(key)
            val properties = azure.call { source.properties }
            refuseExisting(destination) { startCopy(azure, source, properties, destination) }
            waitForCopy(azure, key, destination)
            deleteSource(azure, key, destination, properties.eTag)
        }
        return mapper.createObjectNode()
    }

    private fun startCopy(azure: AzureAccess, source: BlobClient, properties: BlobProperties, destination: String) {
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
        } catch (e: AzureException) {
            if (e.code != BlobErrorCode.SOURCE_CONDITION_NOT_MET) throw e
            throw RuntimeException("A different program changed $key during the rename. The old object stays. Try again.", e)
        }
    }

    // The poller of the SDK hides the reason when it cannot read the state of the copy.
    private fun waitForCopy(azure: AzureAccess, key: String, destination: String) {
        while (true) {
            val copy = try {
                azure.call { azure.blob(destination).properties }
            } catch (e: AzureException) {
                throw RuntimeException("The app cannot read the state of the copy $destination, so the old object $key stays. ${e.message}", e)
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

class AzureDeleteFolderHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val prefix = folderPrefix(params)
        // The limit applies to each request, not to the full operation.
        val deleted = withAzure(params, metadataLimit(params)) { FolderDelete(it, prefix).run() }
        return mapper.createObjectNode().put("deleted", deleted)
    }
}

private class FolderDelete(private val azure: AzureAccess, private val prefix: String) {
    private class Failure(val key: String, val cause: RuntimeException)

    private val deleted = AtomicLong()
    private val failure = AtomicReference<Failure>()

    fun run(): Long {
        val markers = mutableListOf<String>()
        var token: String? = null
        do {
            val page = azure.page(prefix, token)
            val (folders, blobs) = page.items.partition { isFolderMarker(it.metadata) }
            markers += folders.map { it.name }
            deleteBlobs(blobs.map { it.name })
            token = page.nextToken
        } while (token != null)
        // Azure refuses to delete a folder marker while the folder has content.
        for (marker in markers.sortedByDescending { it.length } + ownMarker()) {
            delete(marker)
            stopAfterFailure()
        }
        return deleted.get()
    }

    // One request deletes only one blob.
    private fun deleteBlobs(keys: List<String>) {
        if (keys.isEmpty()) return
        Executors.newFixedThreadPool(minOf(keys.size, DELETE_THREADS)).use { pool ->
            pool.invokeAll(keys.map { key ->
                Callable { if (failure.get() == null && delete(key)) deleted.incrementAndGet() }
            })
        }
        stopAfterFailure()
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
            if (e.code != BlobErrorCode.BLOB_NOT_FOUND) throw e
            return emptyList()
        }
    }

    companion object {
        const val DELETE_THREADS = 8
    }
}
