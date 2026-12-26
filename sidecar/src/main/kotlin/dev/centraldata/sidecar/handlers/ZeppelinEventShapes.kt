package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.model.PARAGRAPH_DATES
import dev.centraldata.sidecar.model.ZeppelinNote
import dev.centraldata.sidecar.model.ZeppelinParagraph
import dev.centraldata.sidecar.model.serverOffset

/** Gives the note and the paragraph of an event the shape of the answers of zeppelin.note.get and zeppelin.paragraph.get. */
internal class ZeppelinEventShapes(private val mapper: ObjectMapper, private val modelMapper: ObjectMapper) {
    fun normalize(op: String, data: JsonNode): JsonNode {
        if (data !is ObjectNode) return data
        val result = data.deepCopy()
        when (op) {
            "NOTE" -> result.get("note")?.takeIf { it.isObject }?.let {
                addOffsets(result, it.path("paragraphs"))
                result.set<ObjectNode>("note", mapper.valueToTree(modelMapper.treeToValue(it, ZeppelinNote::class.java)))
            }
            "PARAGRAPH", "PARAGRAPH_ADDED" -> result.get("paragraph")?.takeIf { it.isObject }?.let {
                addOffsets(result, listOf(it))
                result.set<ObjectNode>("paragraph", mapper.valueToTree(modelMapper.treeToValue(it, ZeppelinParagraph::class.java)))
            }
        }
        return result
    }

    private fun addOffsets(data: ObjectNode, paragraphs: Iterable<JsonNode>) {
        val offsets = paragraphs.flatMap { cell -> PARAGRAPH_DATES.mapNotNull { serverOffset(cell.path(it).asText("")) } }.toMap()
        if (offsets.isNotEmpty()) data.set<ObjectNode>("offsets", mapper.valueToTree(offsets))
    }
}
