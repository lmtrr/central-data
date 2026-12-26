package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.model.ZeppelinNote
import dev.centraldata.sidecar.model.ZeppelinNoteInfo
import dev.centraldata.sidecar.model.ZeppelinNoteJobs
import dev.centraldata.sidecar.requireText
import java.net.HttpURLConnection

class ZeppelinNotesHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = unwrap("GET", params, "/notebook")
        return mapper.valueToTree(readModel<List<ZeppelinNoteInfo>>(body))
    }
}

class ZeppelinNoteGetHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val body = unwrap("GET", params, "/notebook/${params.requireText("noteId")}")
        return mapper.valueToTree(readModel<ZeppelinNote>(body))
    }
}

class ZeppelinNoteCreateHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val path = params.requireText("path")
        val body = newNoteBody(mapper, path).put("addingEmptyParagraph", true)
        return explainPath(path) { unwrap("POST", params, "/notebook", body) }
    }
}

/** Zeppelin 0.12.1 changed the field "name" to "notePath". Each version ignores the field that it does not know. */
private fun newNoteBody(mapper: ObjectMapper, path: String) = mapper.createObjectNode().put("name", path).put("notePath", path)

private const val PATH_CHARACTERS = 255
private val POSSIBLY_REFUSED_PATH = Regex("""%|\.\.|(^|/)\.(/|$)""")
private const val PATH_RULES = "Zeppelin did not accept the path of the note. A path cannot have \"..\", and it must have less than " +
    "$PATH_CHARACTERS characters. New versions of Zeppelin also refuse most paths with \"%\"."

/** Zeppelin gives no reason when it refuses a path. The rules are different in each version, so the server decides. */
private fun explainPath(path: String, send: () -> JsonNode): JsonNode = try {
    send()
} catch (e: HttpStatusException) {
    val isRefused = path.length >= PATH_CHARACTERS || POSSIBLY_REFUSED_PATH.containsMatchIn(path)
    throw if (e.status == HttpURLConnection.HTTP_INTERNAL_ERROR && isRefused) RuntimeException(PATH_RULES, e) else e
}

class ZeppelinNoteDuplicateHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val path = params.requireText("path")
        return explainPath(path) {
            unwrap("POST", params, "/notebook/${params.requireText("noteId")}", newNoteBody(mapper, path))
        }
    }
}

class ZeppelinNoteRenameHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val path = params.requireText("path")
        val body = mapper.createObjectNode().put("name", path)
        return explainPath(path) { unwrap("PUT", params, "/notebook/${params.requireText("noteId")}/rename", body) }
    }
}

class ZeppelinNoteDeleteHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("DELETE", params, "/notebook/${params.requireText("noteId")}")
    }
}

class ZeppelinNoteRunAllHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("POST", params, "/notebook/job/${params.requireText("noteId")}")
    }
}

class ZeppelinNoteStopAllHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val cancelled = mutableSetOf<ZeppelinActiveCell>()
        repeat(STOP_CHECKS) {
            val jobs = noteJobs(params)
            val active = activeCells(jobs)
            if (active.isEmpty() && !jobs.isRunning) return mapper.nullNode()
            // Some interpreters stop slowly, so a cell gets one cancel for each status.
            val started = active - cancelled
            started.forEach { cancel(params, it) }
            cancelled += started
            Thread.sleep(STOP_CHECK_INTERVAL_MS)
        }
        val jobs = noteJobs(params)
        val active = activeCells(jobs)
        val onlySlowCells = active.isNotEmpty() && cancelled.containsAll(active)
        if (onlySlowCells || (active.isEmpty() && !jobs.isRunning)) return mapper.nullNode()
        // This request also sets an abort flag on idle cells, and their next run then ends at once. Use it last.
        return unwrap("DELETE", params, jobPath(params))
    }

    // After the cancel of a running cell, Zeppelin starts the next pending cell. Thus the pending cells are first.
    private fun activeCells(jobs: ZeppelinNoteJobs): List<ZeppelinActiveCell> = ACTIVE_STATUSES.flatMap { status ->
        jobs.paragraphs.filter { it.status == status }.map { ZeppelinActiveCell(it.id, status) }
    }

    private fun cancel(params: JsonNode, cell: ZeppelinActiveCell) {
        try {
            unwrap("DELETE", params, "${jobPath(params)}/${cell.id}")
        } catch (e: HttpStatusException) {
            // Zeppelin can refuse the cancel of a cell that ended after the read.
            if (activeCells(noteJobs(params)).any { it.id == cell.id }) throw e
        }
    }

    private companion object {
        const val STOP_CHECKS = 8
        const val STOP_CHECK_INTERVAL_MS = 400L
        val ACTIVE_STATUSES = listOf("PENDING", "RUNNING")
    }
}

private data class ZeppelinActiveCell(val id: String, val status: String)

class ZeppelinNoteJobsHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return mapper.valueToTree(noteJobs(params))
    }
}

class ZeppelinNoteClearHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return unwrap("PUT", params, "/notebook/${params.requireText("noteId")}/clear")
    }
}
