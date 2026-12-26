package dev.centraldata.sidecar.handlers

import org.jsoup.Jsoup

private const val NAME_LABEL = "Log Type:"
private const val SIZE_LABEL = "Log Length:"

/** A page of the JobHistory server with one or more logs. Hadoop 3.1 and older versions have no REST service for these logs. */
internal class YarnLogPage(html: String) {
    // A parser of HTML ignores the first new line after <pre>, but here it is a part of the log.
    private val content = Jsoup.parse(html.replace("<pre>", "<pre>\n")).select("td.content")

    /** The page gives this text in place of the logs. */
    val problem: String? = content.select("> h1").firstOrNull()?.text()

    fun files(): List<YarnLogFile> = values(NAME_LABEL).zip(sizes()) { name, size -> YarnLogFile(name, size) }

    /** The end of the first log of the page. */
    fun tail(): YarnLogTail {
        val total = sizes().firstOrNull() ?: throw UnreadableAnswerException()
        // The page can start in the middle of a character.
        val text = content.select("> pre").first()?.wholeText().orEmpty().trimStart('\uFFFD')
        return YarnLogTail(total, text.toByteArray())
    }

    private fun sizes(): List<Long> = values(SIZE_LABEL).map { it.toLongOrNull() ?: throw UnreadableAnswerException() }

    private fun values(label: String): List<String> =
        content.select("> p").map { it.ownText() }.filter { it.startsWith(label) }.map { it.removePrefix(label).trim() }
}
