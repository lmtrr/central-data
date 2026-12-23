package dev.centraldata.sidecar.handlers

private val DIGITS = '0'..'9'

/** Compares the digits in names as numbers and all other characters as text, so `id=2` comes before `id=12`. */
internal object PartitionNameOrder : Comparator<String> {
    override fun compare(a: String, b: String): Int {
        var i = 0
        var j = 0
        while (i < a.length && j < b.length) {
            if (a[i] !in DIGITS || b[j] !in DIGITS) {
                if (a[i] != b[j]) return a[i].compareTo(b[j])
                i++
                j++
                continue
            }
            val endA = skip(a, i) { it in DIGITS }
            val endB = skip(b, j) { it in DIGITS }
            val order = compareNumbers(a, i, endA, b, j, endB)
            if (order != 0) return order
            i = endA
            j = endB
        }
        val rest = (a.length - i).compareTo(b.length - j)
        // "02" and "2" have the same value. The text gives them a fixed order.
        return if (rest != 0) rest else a.compareTo(b)
    }
}

private fun compareNumbers(a: String, startA: Int, endA: Int, b: String, startB: Int, endB: Int): Int {
    val firstA = skip(a, startA, endA) { it == '0' }
    val firstB = skip(b, startB, endB) { it == '0' }
    val length = endA - firstA
    if (length != endB - firstB) return length.compareTo(endB - firstB)
    for (k in 0 until length) {
        val order = a[firstA + k].compareTo(b[firstB + k])
        if (order != 0) return order
    }
    return 0
}

private inline fun skip(text: String, start: Int, end: Int = text.length, matches: (Char) -> Boolean): Int {
    var index = start
    while (index < end && matches(text[index])) index++
    return index
}
