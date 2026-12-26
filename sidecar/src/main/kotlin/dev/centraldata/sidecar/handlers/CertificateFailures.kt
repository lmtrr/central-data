package dev.centraldata.sidecar.handlers

import java.security.cert.CertPathBuilderException
import java.security.cert.CertificateException
import java.security.cert.CertificateExpiredException
import java.security.cert.CertificateNotYetValidException
import javax.net.ssl.SSLPeerUnverifiedException

// Java has no exception type for this, but only its messages about the names start with this word.
private const val NO_MATCHING_NAME = "No "

/** Tells the user what to do about the certificate of [server], or gives null when [e] has a different cause. */
internal fun certificateMessage(e: Throwable, server: String): String? {
    val causes = causes(e)
    return when {
        causes.any { it is CertificateExpiredException || it is CertificateNotYetValidException } ->
            "The certificate of $server is expired or not valid yet. Renew it, or check the clock of this Mac."
        causes.any { it is CertPathBuilderException } ->
            "This Mac does not trust the certificate of $server. If you know this server, add its certificate to Keychain Access, " +
                "set it to Always Trust for SSL, and start the app again."
        causes.any(::isOtherName) ->
            "The certificate of $server is for a different host name. Use the name that the certificate has."
        else -> null
    }
}

private fun isOtherName(e: Throwable): Boolean =
    e is SSLPeerUnverifiedException || (e is CertificateException && e.message.orEmpty().startsWith(NO_MATCHING_NAME))
