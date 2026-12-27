package dev.centraldata.sidecar.handlers

import java.security.cert.CertPathBuilderException
import java.security.cert.CertificateException
import java.security.cert.CertificateExpiredException
import java.security.cert.CertificateNotYetValidException
import javax.net.ssl.SSLPeerUnverifiedException

// Java has no exception type for this, but only its messages about the names start with this word.
private const val NO_MATCHING_NAME = "No "

// Java gives the alert of the server only in the text of the exception.
private val SERVER_ALERT = Regex("""Received fatal alert: (\w+)""")
private val CLIENT_CERTIFICATE_ALERTS = setOf("certificate_required", "bad_certificate")
private const val OLD_VERSION_ALERT = "protocol_version"
private const val NO_COMMON_SETTINGS_ALERT = "handshake_failure"

/** Tells why the TLS connection to [server] is not possible, or gives null when [e] has a different cause. */
internal fun tlsMessage(e: Throwable, server: String): String? {
    val causes = causes(e)
    return when {
        causes.any { it is CertificateExpiredException || it is CertificateNotYetValidException } ->
            "The certificate of $server is expired or not valid yet. Renew it, or check the clock of this Mac."
        causes.any { it is CertPathBuilderException } ->
            "This Mac does not trust the certificate of $server. If you know this server, add its certificate to Keychain Access, " +
                "set it to Always Trust for SSL, and start the app again."
        causes.any(::isOtherName) ->
            "The certificate of $server is for a different host name. Use the name that the certificate has."
        else -> causes.firstNotNullOfOrNull { alertMessage(it, server) }
    }
}

private fun alertMessage(e: Throwable, server: String): String? {
    val alert = SERVER_ALERT.find(e.message.orEmpty())?.groupValues?.get(1)
    return when {
        alert in CLIENT_CERTIFICATE_ALERTS -> "$server needs a client certificate, which this app does not support."
        alert == OLD_VERSION_ALERT -> "$server accepts only an old version of TLS. This app needs TLS 1.2 or later."
        alert == NO_COMMON_SETTINGS_ALERT ->
            "$server refused the TLS settings of this app. The server is possibly old, or it needs a client certificate."
        else -> null
    }
}

private fun isOtherName(e: Throwable): Boolean =
    e is SSLPeerUnverifiedException || (e is CertificateException && e.message.orEmpty().startsWith(NO_MATCHING_NAME))
