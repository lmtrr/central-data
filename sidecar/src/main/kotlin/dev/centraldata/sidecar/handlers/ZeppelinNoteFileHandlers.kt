package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.cfg.JsonNodeFeature
import com.fasterxml.jackson.databind.json.JsonMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.jsonFactory
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import java.nio.file.Files

class ZeppelinNoteExportHandler(mapper: ObjectMapper) : ZeppelinHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val destination = downloadDestination(params)
        val body = unwrap("GET", params, "/notebook/export/${params.requireText("noteId")}")
        // Zeppelin returns the note as a JSON string inside the envelope.
        val note = if (body.isTextual) body.asText() else mapper.writeValueAsString(body)
        val root = exactNumbers.readTree(note)
        val removedValues = removePasswords(root)
        val content = if (removedValues == 0) note else exactNumbers.writerWithDefaultPrettyPrinter().writeValueAsString(root)
        val bytes = destination.save { temp -> Files.writeString(temp, content) }
        return mapper.createObjectNode().put("bytes", bytes).put("removedValues", removedValues)
    }

    private fun removePasswords(note: JsonNode): Int {
        val texts = note.path("paragraphs").map { it.path("text").textValue().orEmpty() }
        val fromParagraphs = note.path("paragraphs").zip(texts).sumOf { (paragraph, text) ->
            val code = ZeppelinFormCode(text)
            removeValues(paragraph.at("/settings/params"), paragraph.at("/settings/forms")) { name, form ->
                isCellPassword(name, form, code)
            }
        }
        val noteCode = ZeppelinFormCode(texts.joinToString("\n"))
        return fromParagraphs + removeValues(note.path("noteParams"), note.path("noteForms")) { name, form ->
            isNotePassword(name, form, noteCode)
        }
    }

    /** Zeppelin 0.12.1 sends no type, so there the code must show the passwords. */
    private fun isCellPassword(name: String, form: JsonNode, code: ZeppelinFormCode): Boolean {
        val type = form.path("type").textValue()
        if (type != null) return type == PASSWORD_TYPE
        return !form.hasNonNull("options") && code.canMakePassword(name)
    }

    /** After a Python run, Zeppelin gives the type of a text field to a password of the note. So only the code is a proof. */
    private fun isNotePassword(name: String, form: JsonNode, code: ZeppelinFormCode): Boolean {
        if (form.hasNonNull("options")) return false
        return form.path("type").textValue() == PASSWORD_TYPE || !code.showsNoteText(name)
    }

    /** Returns the number of names that lost a value. */
    private fun removeValues(params: JsonNode, forms: JsonNode, isPassword: (String, JsonNode) -> Boolean): Int {
        val names = listOf(params, forms).flatMap { it.fieldNames().asSequence() }.toSet()
        return names.filter { isPassword(it, forms.path(it)) }.count { name ->
            val saved = (params as? ObjectNode)?.remove(name)
            val default = (forms.path(name) as? ObjectNode)?.remove("defaultValue")
            listOfNotNull(saved, default).any { it.asText().isNotEmpty() }
        }
    }

    private companion object {
        const val PASSWORD_TYPE = "Password"
        // A double would change the digits of a long number of the note.
        val exactNumbers: ObjectMapper = JsonMapper.builder(jsonFactory()).enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
            .disable(JsonNodeFeature.STRIP_TRAILING_BIGDECIMAL_ZEROES).build()
    }
}

/** The forms that a text shows. The same rules are in src/zeppelin/forms.ts. */
private class ZeppelinFormCode(private val text: String) {
    private val passwords = literalNames(PASSWORD_TEMPLATE, PASSWORD_CALL)
    private val textForms = literalNames(TEXT_TEMPLATE, TEXT_CALL)
    private val noteTextForms = literalNames(NOTE_TEXT_TEMPLATE, NOTE_TEXT_CALL)
    private val hasComputedPassword = COMPUTED_PASSWORD_CALL.containsMatchIn(text)

    /** The value of a name that the text does not contain can be an old password. */
    fun canMakePassword(name: String): Boolean =
        name in passwords || (hasComputedPassword && name !in textForms) || !contains(name)

    fun showsNoteText(name: String): Boolean = name in noteTextForms && name !in passwords

    private fun contains(name: String): Boolean =
        Regex("""(?<![\p{L}\p{N}_])${Regex.escape(name)}(?![\p{L}\p{N}_])""").containsMatchIn(text)

    private fun literalNames(vararg patterns: Regex): Set<String> =
        patterns.flatMap { it.findAll(text) }.mapNotNull { it.groups["name"]?.value?.trim() }.toSet()

    companion object {
        private const val LITERAL_NAME =
            """(?:name\s*=\s*)?(?<quote>["'])(?<name>(?:(?!\k<quote>)[^\\\n])*)\k<quote>\s*[,)]"""
        private val PASSWORD_TEMPLATE = Regex("""\$\{\s*password\s*:(?<name>[^=}(]+)""")
        private val PASSWORD_CALL = Regex("""\.\s*(?:password|notePassword)\s*\(\s*$LITERAL_NAME""")
        private val TEXT_TEMPLATE = Regex("""\$\{(?<name>[^=}(]+)""")
        private val TEXT_CALL = Regex("""\bz\s*\.\s*(?:input|textbox|noteInput|noteTextbox)\s*\(\s*$LITERAL_NAME""")
        private val NOTE_TEXT_TEMPLATE = Regex("""\$\$\{(?<name>[^=}(]+)""")
        private val NOTE_TEXT_CALL = Regex("""\bz\s*\.\s*(?:noteInput|noteTextbox)\s*\(\s*$LITERAL_NAME""")
        private val COMPUTED_PASSWORD_CALL = Regex("""\.\s*password\s*\(\s*(?!$LITERAL_NAME|[\s)])""")
    }
}

class ZeppelinNoteImportHandler(mapper: ObjectMapper) : ZeppelinNotePathHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val source = java.io.File(params.requireText("source"))
        if (!source.isFile) throw InvalidParamsException("File not found: $source")
        val note = (runCatching { mapper.readTree(source) }.getOrNull() as? ObjectNode)?.takeIf { it.has("paragraphs") }
            ?: throw RuntimeException("The file is not a Zeppelin note.")
        val folder = params.optionalText("folder").orEmpty().trim('/')
        val name = note.get("name")?.asText()?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
            ?: source.nameWithoutExtension
        val notePath = "/" + listOf(folder, name).filter { it.isNotEmpty() }.joinToString("/")
        // Zeppelin 0.8 and older versions ignore the parameter and use this field.
        note.put("name", notePath)
        val encoded = encodeUrlPart(notePath)
        val noteId = explainPath(params, notePath) { unwrap("POST", params, "/notebook/import?notePath=$encoded", note) }
        return mapper.createObjectNode().put("noteId", noteId.asText()).put("path", notePath)
    }
}
