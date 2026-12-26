package dev.centraldata.sidecar.handlers

import com.azure.core.util.BinaryData
import com.azure.core.util.Context
import com.azure.storage.blob.models.BlobHttpHeaders
import com.azure.storage.blob.models.BlockListType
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
        refuseExistingBlob(key, onConflict = { conflict ->
            val own = try {
                isOwn()
            } catch (e: AzureException) {
                throw possibleOwnUpload(key, e)
            }
            if (!own) throw alreadyExists(key, conflict)
        }, change)
    }

    // A blob of a different program with the same content is the same result for the user.
    private fun hasContent(azure: AzureAccess, key: String, source: Path, size: Long): Boolean {
        val blob = azure.call { azure.blob(key).properties }
        return blob.blobSize == size && blob.contentMd5.contentEquals(md5(source))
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
