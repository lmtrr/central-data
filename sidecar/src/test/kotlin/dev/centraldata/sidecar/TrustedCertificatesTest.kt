package dev.centraldata.sidecar

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Files
import java.nio.file.Path
import java.security.KeyStore
import java.security.cert.X509Certificate
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

class TrustedCertificatesTest {
    private val names = listOf("centraldata.certificates", "javax.net.ssl.trustStore",
        "javax.net.ssl.trustStoreType", "javax.net.ssl.trustStorePassword")

    private fun trustedNames(): Set<String> {
        val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        factory.init(null as KeyStore?)
        return factory.trustManagers.filterIsInstance<X509TrustManager>()
            .flatMap { it.acceptedIssuers.map(X509Certificate::getSubjectX500Principal) }.map { it.name }.toSet()
    }

    private fun trustCertificatesOf(file: Path, check: () -> Unit) {
        val before = names.associateWith { System.getProperty(it) }
        try {
            System.setProperty("centraldata.certificates", file.toString())
            trustSystemCertificates()
            check()
        } finally {
            before.forEach { (name, value) -> if (value == null) System.clearProperty(name) else System.setProperty(name, value) }
        }
    }

    @Test
    fun `a company CA is trusted together with the certificates of Java`(@TempDir dir: Path) {
        val ca = javaClass.getResourceAsStream("/company-ca.der")!!.use { it.readBytes() }
        val known = trustedNames()
        // The file has the certificates one after the other.
        val file = Files.write(dir.resolve("trusted.der"), ca + ca)
        trustCertificatesOf(file) { assertEquals(known + "CN=Central Data Test CA", trustedNames()) }
        assertTrue(known.isNotEmpty())
        assertEquals(2, Files.list(dir).use { it.count() })
    }

    @Test
    fun `a damaged certificate file keeps the certificates of Java`(@TempDir dir: Path) {
        val file = Files.write(dir.resolve("trusted.der"), byteArrayOf(0x30, 0x05, 1))
        trustCertificatesOf(file) { assertNull(System.getProperty("javax.net.ssl.trustStore")) }
    }
}
