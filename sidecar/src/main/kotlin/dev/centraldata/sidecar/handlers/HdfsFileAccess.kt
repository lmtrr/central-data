package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper

// The nine permissions and the sticky bit. WebHDFS refuses a value with more bits.
private const val PERMISSION_BITS = 0b1_111_111_111
private const val GROUP_AND_OTHER_BITS = 0b111_111
private const val OWNER_SHIFT = 6
private const val GROUP_SHIFT = 3
private const val READ_BIT = 0b100

/** Gives a new file the permission and the ACL of the file that it replaces. */
abstract class HdfsFileAccess(mapper: ObjectMapper) : HdfsHandler(mapper) {
    /** The text of the server has no zeros at the start, and it can have more bits, for example for an ACL. */
    private fun permissionBits(status: JsonNode): Int? =
        status.path("permission").asText().toIntOrNull(OCTAL)?.let { it and PERMISSION_BITS }

    private fun octalPermission(status: JsonNode): String? = permissionBits(status)?.let(::permissionText)

    private fun hasAcl(status: JsonNode): Boolean = status.path("aclBit").asBoolean()

    /**
     * The group bits can be the mask of an ACL, also of the default ACL that the folder gives to the new file. An ACL can
     * refuse a user that the other bits permit. Thus only the owner can open the new file during the transfer.
     */
    protected fun createPermission(old: JsonNode): String? =
        permissionBits(old)?.let { permissionText(it and GROUP_AND_OTHER_BITS.inv()) }

    protected fun keepAccess(params: JsonNode, temp: String, path: String, old: JsonNode) {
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
        val response = bytes(params, opUrl(params, "SETACL", "&aclspec=${encodeUrlPart(aclSpec)}", path), "PUT")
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
}
