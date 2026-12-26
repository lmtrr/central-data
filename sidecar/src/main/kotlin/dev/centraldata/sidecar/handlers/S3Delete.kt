package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.requireText
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.ObjectIdentifier

private const val WHITE_SPACE = "\t\n\r"

class S3DeleteHandler(mapper: ObjectMapper) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val key = objectKey(params)
        withS3(params, metadataLimit(params)) { s3 -> s3.deleteObject { it.bucket(bucket).key(key) } }
        return mapper.createObjectNode()
    }
}

class S3DeleteFolderHandler(mapper: ObjectMapper, private val transfers: Transfers = Transfers(mapper)) : S3ChangeHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val bucket = params.requireText("bucket")
        val prefix = folderPrefix(params)
        // The SDK applies the limit to each request, not to the full operation.
        val deleted = transfers.runDelete(params) { transfer ->
            withS3(params, metadataLimit(params)) { deleteAll(it, bucket, prefix, transfer) }
        }
        return mapper.createObjectNode().put("deleted", deleted)
    }

    private fun deleteAll(s3: S3Client, bucket: String, prefix: String, transfer: Transfer): Long {
        val pages = s3.listObjectsV2Paginator(listRequest(bucket, prefix).build())
        var deleted = 0L
        for (page in pages) {
            val keys = page.contents().map { it.key() }
            // Without more objects the delete is complete, so a stop has no effect.
            if (keys.isEmpty()) continue
            if (transfer.isStopped) throw deleteStopped(deleted)
            deleted += deletePage(s3, bucket, keys, deleted)
            transfer.progress(deleted)
        }
        return deleted
    }

    private fun deletePage(s3: S3Client, bucket: String, keys: List<String>, deletedBefore: Long): Int {
        val (listed, single) = keys.partition(::fitsXml)
        single.forEach { key -> s3.deleteObject { it.bucket(bucket).key(key) } }
        if (listed.isEmpty()) return keys.size
        val objects = listed.map { ObjectIdentifier.builder().key(it).build() }
        val errors = s3.deleteObjects { request -> request.bucket(bucket).delete { it.objects(objects).quiet(true) } }.errors()
        val first = errors.firstOrNull() ?: return keys.size
        val deleted = deletedBefore + keys.size - errors.size
        throw RuntimeException("The delete stopped after $deleted objects. ${first.key()}: ${first.code()}: ${first.message()}")
    }
}

/** The request for many keys is XML, and the server refuses the full request when it has a different control character. */
private fun fitsXml(key: String): Boolean = key.none { (it < ' ' && it !in WHITE_SPACE) || it >= '\uFFFE' }
