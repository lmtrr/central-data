package dev.centraldata.sidecar.handlers

import com.azure.core.util.BinaryData
import com.azure.core.util.Context
import com.azure.storage.blob.models.BlobErrorCode
import com.azure.storage.blob.models.BlobRequestConditions
import com.azure.storage.blob.options.BlockBlobSimpleUploadOptions
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.RpcHandler

private const val ANY_VERSION = "*"
private val BLOB_EXISTS = setOf(BlobErrorCode.BLOB_ALREADY_EXISTS, BlobErrorCode.CONDITION_NOT_MET, BlobErrorCode.TARGET_CONDITION_NOT_MET,
    BlobErrorCode.PENDING_COPY_OPERATION)

internal fun newBlobOnly() = BlobRequestConditions().setIfNoneMatch(ANY_VERSION)

/**
 * Azure itself refuses a blob that exists, so no different program can make it between a check and the change.
 * After a lost answer the SDK sends the request again, and then Azure refuses the blob of the first request.
 * [onConflict] can find such a blob and give its result.
 */
internal fun <T> refuseExistingBlob(key: String, onConflict: (AzureException) -> T = { throw alreadyExists(key, it) }, change: () -> T): T = try {
    change()
} catch (e: AzureException) {
    if (e.code !in BLOB_EXISTS) throw e
    onConflict(e)
}

class AzureMkdirHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = newFolderKey(params)
        val options = BlockBlobSimpleUploadOptions(BinaryData.fromBytes(ByteArray(0))).setRequestConditions(newBlobOnly())
        withAzure(params, metadataLimit(params)) { azure ->
            refuseExistingBlob(key, onConflict = { if (!isOwnFolder(azure, key)) throw alreadyExists(key, it) }) {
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
