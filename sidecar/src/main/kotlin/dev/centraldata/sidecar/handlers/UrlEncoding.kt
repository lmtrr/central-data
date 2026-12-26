package dev.centraldata.sidecar.handlers

import java.net.URLEncoder

/** Encodes one name of a path, or one value of a query. A plus sign means a space only in a query. */
internal fun encodeUrlPart(text: String): String = URLEncoder.encode(text, Charsets.UTF_8).replace("+", "%20")
