package dev.centraldata.sidecar.handlers

import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction

// The longest UTF-8 character has 4 bytes, so an incomplete one has 3 bytes or less.
private const val MAX_PARTIAL_BYTES = 3
private const val CONTINUATION_MASK = 0xC0
private const val CONTINUATION_BITS = 0x80

/** Returns the number of bytes at the end that start a character but do not complete it. */
internal fun incompleteUtf8Tail(bytes: ByteArray): Int {
    val length = minOf(MAX_PARTIAL_BYTES, bytes.size)
    val end = ByteBuffer.wrap(bytes, bytes.size - length, length)
    // The decoder leaves an incomplete character in the buffer when more input can follow.
    Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPLACE)
        .decode(end, CharBuffer.allocate(MAX_PARTIAL_BYTES), false)
    return end.remaining()
}

/** Returns the number of bytes at the start that belong to a character that started before. */
internal fun partialUtf8Head(bytes: ByteArray): Int {
    val count = bytes.takeWhile { it.toInt() and CONTINUATION_MASK == CONTINUATION_BITS }.size
    return if (count > MAX_PARTIAL_BYTES) 0 else count
}
