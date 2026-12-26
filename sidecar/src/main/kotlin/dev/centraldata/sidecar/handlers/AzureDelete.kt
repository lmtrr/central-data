package dev.centraldata.sidecar.handlers

import com.azure.core.util.Context
import com.azure.storage.blob.models.BlobErrorCode
import com.azure.storage.blob.models.BlobRequestConditions
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.RpcHandler
import java.net.HttpURLConnection
import java.time.Duration
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/** Deletes a blob. A blob that is gone already is not a failure. */
internal fun AzureAccess.delete(key: String, etag: String? = null) {
    try {
        call { blob(key).deleteWithResponse(null, BlobRequestConditions().setIfMatch(quoted(etag)), null, Context.NONE) }
    } catch (e: AzureException) {
        if (e.code != BlobErrorCode.BLOB_NOT_FOUND) throw e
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
