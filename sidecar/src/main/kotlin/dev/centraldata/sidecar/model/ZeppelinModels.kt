package dev.centraldata.sidecar.model

import com.fasterxml.jackson.databind.annotation.JsonDeserialize
import com.fasterxml.jackson.databind.util.StdConverter
import java.time.DateTimeException
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

data class ZeppelinNoteInfo(
    val id: String = "",
    val name: String = "",
    val path: String? = null,
)

data class ZeppelinMsg(val type: String? = null, val data: String? = null)

data class ZeppelinResults(val code: String? = null, val msg: List<ZeppelinMsg>? = null)

// WebSocket events write "2026-12-24T14:25:19+0000". REST answers write "Dec 24, 2026, 2:25:19 PM", and JDK 8 has no comma after the year.
private val ZEPPELIN_DATE = DateTimeFormatter.ofPattern("[uuuu-MM-dd'T'HH:mm:ssZ][MMM d, uuuu[,] h:mm:ss a]", Locale.ENGLISH)
private const val NARROW_NO_BREAK_SPACE = '\u202f'
private const val SECONDS_PER_MINUTE = 60

/** Gives the clock of the server without a zone, because REST answers have no zone. */
private class ServerClock : StdConverter<String, String>() {
    override fun convert(value: String): String = try {
        // New JDKs write this space before AM and PM.
        val date = LocalDateTime.parse(value.replace(NARROW_NO_BREAK_SPACE, ' '), ZEPPELIN_DATE)
        DateTimeFormatter.ISO_LOCAL_DATE_TIME.format(date)
    } catch (_: DateTimeException) {
        value
    }
}

val PARAGRAPH_DATES = listOf("dateUpdated", "dateStarted", "dateFinished")

/** The clock of the server and its offset from UTC in minutes. REST answers have no offset. */
fun serverOffset(value: String): Pair<String, Int>? = try {
    val date = OffsetDateTime.parse(value, ZEPPELIN_DATE)
    DateTimeFormatter.ISO_LOCAL_DATE_TIME.format(date) to date.offset.totalSeconds / SECONDS_PER_MINUTE
} catch (_: DateTimeException) {
    null
}

data class ZeppelinParagraph(
    val id: String = "",
    val title: String? = null,
    val text: String? = null,
    val status: String? = null,
    val user: String? = null,
    @param:JsonDeserialize(converter = ServerClock::class) val dateUpdated: String? = null,
    @param:JsonDeserialize(converter = ServerClock::class) val dateStarted: String? = null,
    @param:JsonDeserialize(converter = ServerClock::class) val dateFinished: String? = null,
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
    val noteParams: com.fasterxml.jackson.databind.JsonNode? = null,
    val noteForms: com.fasterxml.jackson.databind.JsonNode? = null,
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
