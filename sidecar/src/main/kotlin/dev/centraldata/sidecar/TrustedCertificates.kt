package dev.centraldata.sidecar

import org.slf4j.LoggerFactory
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.io.IOException
import kotlin.io.path.inputStream
import kotlin.io.path.outputStream

private const val CERTIFICATES_PROPERTY = "centraldata.certificates"
private const val TRUST_STORE_PROPERTY = "javax.net.ssl.trustStore"
private const val TRUST_STORE_NAME = "trusted-certificates.p12"
// The file has public certificates only. PKCS12 needs some password for its checksum.
private const val TRUST_STORE_PASSWORD = "changeit"

/**
 * Adds the certificates that macOS trusts to the list of Java, for example the CA of a company.
 * The shell writes them to a file. All TLS clients in this process read the system properties.
 */
fun trustSystemCertificates() {
    val file = System.getProperty(CERTIFICATES_PROPERTY) ?: return
    if (System.getProperty(TRUST_STORE_PROPERTY) != null) return
    try {
        val store = writeTrustStore(Path.of(file))
        System.setProperty(TRUST_STORE_PROPERTY, store.toString())
        System.setProperty("javax.net.ssl.trustStoreType", "PKCS12")
        System.setProperty("javax.net.ssl.trustStorePassword", TRUST_STORE_PASSWORD)
    } catch (e: IOException) {
        warn(e)
    } catch (e: GeneralSecurityException) {
        warn(e)
    }
}

private fun warn(e: Exception) =
    LoggerFactory.getLogger("TrustedCertificates").warn("Only the certificates of Java are trusted: {}", e.toString())

/** Reads certificates in DER form, one after the other, and writes them with the certificates of Java. */
internal fun writeTrustStore(certificates: Path): Path {
    val store = KeyStore.getInstance("PKCS12")
    val javaStore = KeyStore.getInstance(Path.of(System.getProperty("java.home"), "lib", "security", "cacerts").toFile(), null as CharArray?)
    store.load(null, null)
    for (alias in javaStore.aliases()) store.setCertificateEntry(alias, javaStore.getCertificate(alias))
    val added = certificates.inputStream().buffered().use { CertificateFactory.getInstance("X.509").generateCertificates(it) }
    added.forEachIndexed { index, certificate -> store.setCertificateEntry("macos-$index", certificate) }

    // A second window of the app can read the file at the same time, so it must never be incomplete.
    val target = certificates.resolveSibling(TRUST_STORE_NAME)
    val draft = Files.createTempFile(target.parent, TRUST_STORE_NAME, null)
    try {
        draft.outputStream().use { store.store(it, TRUST_STORE_PASSWORD.toCharArray()) }
        return Files.move(draft, target, StandardCopyOption.ATOMIC_MOVE)
    } finally {
        Files.deleteIfExists(draft)
    }
}
