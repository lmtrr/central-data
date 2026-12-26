package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonParser
import com.fasterxml.jackson.databind.DeserializationContext
import com.fasterxml.jackson.databind.JsonDeserializer
import com.fasterxml.jackson.databind.util.StdDateFormat
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale

// Spark History Server writes dates like "2024-01-01T00:00:00.000GMT", which StdDateFormat rejects.
private val SPARK_DATE_FORMAT = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSSz", Locale.ENGLISH)

class LenientDateDeserializer : JsonDeserializer<Date>() {
    override fun deserialize(p: JsonParser, ctxt: DeserializationContext): Date? {
        val text = p.text ?: return null
        runCatching { return StdDateFormat().parse(text) }
        runCatching { return Date.from(SPARK_DATE_FORMAT.parse(text, Instant::from)) }
        return null
    }
}
