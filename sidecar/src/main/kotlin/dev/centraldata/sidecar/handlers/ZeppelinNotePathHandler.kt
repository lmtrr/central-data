package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.model.ZeppelinNoteInfo
import java.net.HttpURLConnection

private const val PATH_CHARACTERS = 255
private val POSSIBLY_REFUSED_PATH = Regex("""%|\.\.|(^|/)\.(/|$)""")
private const val PATH_RULES = "Zeppelin did not accept the path of the note. A path cannot have \"..\", and it must have less than " +
    "$PATH_CHARACTERS characters. New versions of Zeppelin also refuse most paths with \"%\"."

/** A request that gives a path to a note. */
abstract class ZeppelinNotePathHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    /**
     * Zeppelin gives no reason for some refused paths, or a reason with Java names.
     * The rules are different in each version, so the server decides.
     */
    protected fun explainPath(params: JsonNode, path: String, send: () -> JsonNode): JsonNode = try {
        send()
    } catch (e: HttpStatusException) {
        if (e.status != HttpURLConnection.HTTP_INTERNAL_ERROR) throw e
        if (path.length >= PATH_CHARACTERS || POSSIBLY_REFUSED_PATH.containsMatchIn(path)) throw RuntimeException(PATH_RULES, e)
        if (!isUsed(params, path)) throw e
        throw RuntimeException("Another note has the path \"$path\" already. Use a different path.", e)
    }

    private fun isUsed(params: JsonNode, path: String): Boolean {
        val notes = runCatching { readModel<List<ZeppelinNoteInfo>>(unwrap("GET", params, "/notebook")) }.getOrDefault(emptyList())
        return notes.any { it.path?.trim('/') == path.trim('/') }
    }
}
