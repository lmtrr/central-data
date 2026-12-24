package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.model.ZeppelinParagraph
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class ZeppelinDatesTest {
    private val mapper = ObjectMapper().registerKotlinModule()

    private fun read(date: String): List<String?> {
        val cell = mapper.readValue<ZeppelinParagraph>(mapper.writeValueAsString(
            mapOf("dateUpdated" to date, "dateStarted" to date, "dateFinished" to date)))
        return listOf(cell.dateUpdated, cell.dateStarted, cell.dateFinished)
    }

    @Test
    fun `a date has one format for the REST and the live formats of Zeppelin`() {
        val formats = listOf(
            "2026-12-04T23:06:27+0900", "Dec 4, 2026, 11:06:27 PM", "Dec 4, 2026, 11:06:27\u202fPM", "Dec 4, 2026 11:06:27 PM",
        )
        for (date in formats) assertEquals(List(3) { "2026-12-04T23:06:27" }, read(date), date)
    }

    @Test
    fun `a date in an unknown format does not change`() {
        assertEquals(List(3) { "4 déc. 2026 à 23:06:27" }, read("4 déc. 2026 à 23:06:27"))
    }
}
