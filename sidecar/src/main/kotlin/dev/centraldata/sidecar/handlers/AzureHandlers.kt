package dev.centraldata.sidecar.handlers

import com.azure.core.util.Context
import com.azure.storage.blob.BlobClient
import com.azure.storage.blob.BlobContainerClient
import com.azure.storage.blob.models.BlobErrorCode
import com.azure.storage.blob.models.BlobItem
import com.azure.storage.blob.models.BlobListDetails
import com.azure.storage.blob.models.BlobRange
import com.azure.storage.blob.models.BlobRequestConditions
import com.azure.storage.blob.models.ListBlobsOptions
import com.azure.storage.blob.options.BlobInputStreamOptions
import com.azure.storage.blob.sas.BlobSasPermission
import com.azure.storage.blob.sas.BlobServiceSasSignatureValues
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import java.nio.file.Files
import java.time.Duration
import java.time.OffsetDateTime

private const val FOLDER_MARKER = "hdi_isfolder"

// A download asks for one block after the other, and a stop loses only the current block.
private const val DOWNLOAD_BLOCK_BYTES = 8 * 1024 * 1024
private const val SAS_VERSION_PROPERTY = "AZURE_STORAGE_SAS_SERVICE_VERSION"

internal fun registerAzure(dispatcher: Dispatcher, mapper: ObjectMapper, transfers: Transfers,
                           retryDelay: Duration = LONG_RETRY_DELAY) {
    dispatcher.register("azure.list", AzureListHandler(mapper))
    dispatcher.register("azure.folderSize", AzureFolderSizeHandler(mapper))
    dispatcher.register("azure.read", AzureReadHandler(mapper))
    dispatcher.register("azure.preview", AzurePreviewHandler(mapper))
    dispatcher.register("azure.download", AzureDownloadHandler(mapper, transfers, retryDelay))
    dispatcher.register("azure.link", AzureLinkHandler(mapper))
    dispatcher.register("azure.upload", AzureUploadHandler(mapper, transfers, retryDelay = retryDelay))
    dispatcher.register("azure.mkdir", AzureMkdirHandler(mapper))
    dispatcher.register("azure.rename", AzureRenameHandler(mapper, retryDelay))
    dispatcher.register("azure.delete", AzureDeleteHandler(mapper))
    dispatcher.register("azure.deleteFolder", AzureDeleteFolderHandler(mapper, transfers, retryDelay))
}

internal class BlobPage(val items: List<BlobItem>, val nextToken: String?)

/** An account with a hierarchical namespace lists each folder also as a blob with this metadata. */
internal fun isFolderMarker(metadata: Map<String, String>?): Boolean =
    metadata.orEmpty().any { (name, value) -> name.equals(FOLDER_MARKER, ignoreCase = true) && value.toBoolean() }

// The SDK removes the quotes from an ETag, but HTTP needs them.
internal fun quoted(etag: String?) = etag?.let { "\"$it\"" }

/** Without a [delimiter], the page has the blobs of all levels. */
internal fun AzureAccess.page(prefix: String, token: String?, delimiter: String? = null): BlobPage = call { container ->
    val options = ListBlobsOptions().setPrefix(prefix.ifEmpty { null }).setMaxResultsPerPage(MAX_KEYS)
        .setDetails(BlobListDetails().setRetrieveMetadata(true))
    val pages = if (delimiter == null) container.listBlobs(options, token, null).iterableByPage()
        else container.listBlobsByHierarchy(delimiter, options, null).iterableByPage(token)
    val page = pages.first()
    BlobPage(page.value, page.continuationToken?.ifEmpty { null })
}

/** Reads pages until [isEnough], but only a limited number in a limited time. The last page has the token of the next one. */
internal fun readPages(token: String?, timeLimit: Duration, isEnough: (BlobPage) -> Boolean, read: (String?) -> BlobPage): List<BlobPage> {
    val start = System.nanoTime()
    val pages = mutableListOf(read(token))
    while (!isEnough(pages.last()) && pages.size < PAGES_PER_CALL && System.nanoTime() - start < timeLimit.toNanos()) {
        pages += read(pages.last().nextToken ?: break)
    }
    return pages
}

internal fun AzureAccess.download(key: String, dest: LocalDestination, etag: String? = null, transfer: Transfer = Transfer(),
                                  limit: Duration? = null): Long = dest.save { temp ->
    call(limit) {
        val options = BlobInputStreamOptions().setBlockSize(DOWNLOAD_BLOCK_BYTES)
            .setRequestConditions(BlobRequestConditions().setIfMatch(quoted(etag)))
        blob(key).openInputStream(options).use { input ->
            transfer.total = input.properties.blobSize
            Files.copy(transfer.counted(input), temp)
        }
    }
    transfer.checkStop()
}

private fun BlobClient.readRange(offset: Long, length: Long, etag: String? = null): ByteArray =
    downloadContentWithResponse(null, BlobRequestConditions().setIfMatch(quoted(etag)), BlobRange(offset, length), false, null, Context.NONE)
        .value.toBytes()

class AzureListHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val prefix = listPrefix(params)
        fun folderPath(item: BlobItem) = when {
            item.isPrefix == true -> item.name
            // The marker is the only sign of a folder without content.
            item.name != prefix && isFolderMarker(item.metadata) -> item.name.removeSuffix(DELIMITER) + DELIMITER
            else -> null
        }
        fun isFile(item: BlobItem) = item.isPrefix != true && item.name != prefix && !isFolderMarker(item.metadata)
        val pages = withAzure(params, metadataLimit(params)) { azure ->
            // Azure can give an empty page that is not the last one.
            readPages(params.optionalText("continuationToken"), PAGES_TIME_LIMIT,
                { page -> page.items.any { folderPath(it) != null || isFile(it) } }) { token ->
                azure.page(searchPrefix(params), token, DELIMITER)
            }
        }
        val items = pages.flatMap { it.items }
        val folders = items.mapNotNull(::folderPath).distinct().map { objectFolder(prefix, it) }
        val objects = items.filter(::isFile).map {
            ObjectEntry(it.name.removePrefix(prefix), it.name, it.properties.contentLength ?: 0L,
                it.properties.lastModified?.toInstant()?.toString(), it.properties.accessTier?.toString())
        }
        return mapper.valueToTree(ObjectPage(folders, objects, pages.last().nextToken))
    }
}

/** Adds up the blobs of a limited number of pages in a limited time. The caller continues with the token and adds the parts. */
class AzureFolderSizeHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val prefix = folderPrefix(params)
        val pages = withAzure(params, metadataLimit(params)) { azure ->
            readPages(params.optionalText("continuationToken"), PAGES_TIME_LIMIT, { false }) { azure.page(prefix, it) }
        }
        val blobs = pages.flatMap { it.items }.filter { it.name != prefix && !isFolderMarker(it.metadata) }
        return mapper.valueToTree(FolderSize(blobs.size, blobs.sumOf { it.properties.contentLength ?: 0L },
            blobs.mapNotNull { it.properties.lastModified }.maxOrNull()?.toInstant()?.toString(), pages.last().nextToken))
    }
}

class AzureReadHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = params.requireText("key")
        return mapper.valueToTree(readText(params) { offset, length -> readPart(params, key, offset, length) })
    }

    private fun readPart(params: JsonNode, key: String, offset: Long, length: Long): ByteArray =
        withAzure(params, metadataLimit(params)) { azure ->
            try {
                azure.call { azure.blob(key).readRange(offset, length) }
            } catch (e: AzureException) {
                // Azure gives this status when no byte exists at the offset, for example in an empty blob.
                if (e.status != S3ReadHandler.RANGE_NOT_SATISFIABLE) throw e
                ByteArray(0)
            }
        }
}

class AzurePreviewHandler(private val mapper: ObjectMapper, private val limits: PreviewLimits = PreviewLimits()) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = params.requireText("key")
        val name = key.substringAfterLast(DELIMITER)
        val format = previewFormat(name)
        return withAzure(params, metadataLimit(params)) { azure ->
            val blob = azure.blob(key)
            val head = azure.call { blob.properties }
            val file = RemoteFile(name, head.blobSize, limits) { offset, length ->
                sameVersion { azure.call(limits.time) { blob.readRange(offset, length.toLong(), head.eTag) } }
            }
            previewStoredFile(format, file, params, mapper) { dest ->
                sameVersion { azure.download(key, dest, head.eTag, limit = limits.time) }
            }
        }
    }

    private fun <T> sameVersion(read: () -> T): T = try {
        read()
    } catch (e: AzureException) {
        if (e.code != BlobErrorCode.CONDITION_NOT_MET) throw e
        throw RuntimeException("The file changed during the preview. Try again.", e)
    }
}

class AzureDownloadHandler(
    private val mapper: ObjectMapper,
    private val transfers: Transfers = Transfers(mapper),
    private val retryDelay: Duration = LONG_RETRY_DELAY,
) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = params.requireText("key")
        val dest = downloadDestination(params)
        val bytes = transfers.run(params) { transfer ->
            withAzure(params, limit = null, longRetry(retryDelay)) { azure ->
                transfer.interruptible { azure.download(key, dest, transfer = transfer) }
            }
        }
        return mapper.createObjectNode().put("bytes", bytes)
    }
}

/** Makes a link that gives read access to one blob for one hour, without a request to Azure. */
class AzureLinkHandler(private val mapper: ObjectMapper) : RpcHandler {
    init {
        // The SDK reads this property one time, and it has no other setting for the version of a link.
        System.setProperty(SAS_VERSION_PROPERTY, AZURE_SERVICE_VERSION.version)
    }

    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val key = params.requireText("key")
        val url = withAzure(params, limit = null) { azure ->
            if (azure.login.sas != null) {
                throw RuntimeException("A temporary link needs the account key, but this connection uses a SAS token.")
            }
            azure.call {
                val blob = azure.blob(key)
                val access = BlobServiceSasSignatureValues(OffsetDateTime.now().plus(LINK_TIME), BlobSasPermission().setReadPermission(true))
                "${blob.blobUrl}?${blob.generateSas(access)}"
            }
        }
        return mapper.createObjectNode().put("url", url)
    }
}
