package dev.centraldata.sidecar.model

data class ZeppelinNoteInfo(
    val id: String = "",
    val name: String = "",
    val path: String? = null,
)

data class ZeppelinMsg(val type: String? = null, val data: String? = null)

data class ZeppelinResults(val code: String? = null, val msg: List<ZeppelinMsg>? = null)

data class ZeppelinParagraph(
    val id: String = "",
    val title: String? = null,
    val text: String? = null,
    val status: String? = null,
    val user: String? = null,
    val dateUpdated: String? = null,
    val dateStarted: String? = null,
    val dateFinished: String? = null,
    val config: com.fasterxml.jackson.databind.JsonNode? = null,
    val settings: com.fasterxml.jackson.databind.JsonNode? = null,
    val progressUpdateIntervalMs: Long? = null,
    val results: ZeppelinResults? = null,
)

data class ZeppelinNote(
    val id: String = "",
    val name: String = "",
    val path: String? = null,
    val defaultInterpreterGroup: String? = null,
    val paragraphs: List<ZeppelinParagraph> = emptyList(),
)

data class ZeppelinParagraphJob(
    val id: String = "",
    val status: String? = null,
    val started: String? = null,
    val finished: String? = null,
    val progress: String? = null,
)

data class ZeppelinNoteJobs(
    val id: String = "",
    val isRunning: Boolean = false,
    val paragraphs: List<ZeppelinParagraphJob> = emptyList(),
)

data class ZeppelinTicket(
    val principal: String = ANONYMOUS,
    val ticket: String = ANONYMOUS,
    val roles: String = "",
) {
    companion object {
        const val ANONYMOUS = "anonymous"
    }
}
