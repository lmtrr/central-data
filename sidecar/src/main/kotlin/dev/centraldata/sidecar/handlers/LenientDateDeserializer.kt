package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonParser
import com.fasterxml.jackson.databind.DeserializationContext
import com.fasterxml.jackson.databind.JsonDeserializer
import com.fasterxml.jackson.databind.util.StdDateFormat
import java.text.SimpleDateFormat
import java.util.Date

// Spark History Server writes dates like "2024-01-01T00:00:00.000GMT", which StdDateFormat rejects.
class LenientDateDeserializer : JsonDeserializer<Date>() {
    override fun deserialize(p: JsonParser, ctxt: DeserializationContext): Date? {
        val text = p.text ?: return null
        runCatching { return StdDateFormat().parse(text) }
        runCatching { return SPARK_DATE_FORMAT.get().parse(text) }
        return null
    }

    companion object {
        private val SPARK_DATE_FORMAT = ThreadLocal.withInitial {
            SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSz")
        }
    }
}
