package dev.centraldata.sidecar.handlers

import com.azure.storage.blob.BlobClient
import com.azure.storage.blob.models.BlobBeginCopySourceRequestConditions
import com.azure.storage.blob.models.BlobErrorCode
import com.azure.storage.blob.models.BlobProperties
import com.azure.storage.blob.models.CopyStatusType
import com.azure.storage.blob.options.BlobBeginCopyOptions
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.RpcHandler
import java.net.URI
import java.time.Duration

private val COPY_POLL_INTERVAL = Duration.ofMillis(500)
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
            val copyId = refuseExistingBlob(destination, onConflict = { throw conflictError(azure, source, destination, it) }) {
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
        val target = try {
            azure.call { azure.blob(destination).properties }
        } catch (e: AzureException) {
            return possibleOwnRename(source.blobName, destination, e)
        }
        if (target.copySource?.let { isSameBlob(it, source.blobUrl) } != true) return alreadyExists(destination, conflict)
        return possibleOwnRename(source.blobName, destination, conflict)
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
