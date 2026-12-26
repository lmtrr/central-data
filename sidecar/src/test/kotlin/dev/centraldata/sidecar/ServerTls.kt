package dev.centraldata.sidecar

import java.nio.file.Path
import java.security.KeyStore
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory

internal const val KEY_STORE_NAME = "server.p12"
internal const val KEY_PASSWORD = "changeit"

/** Makes a certificate for [names], for example "dns:host". The result is for its server, and for a client that trusts it. */
internal fun serverTls(dir: Path, names: String): SSLContext {
    val file = dir.resolve(KEY_STORE_NAME)
    val keytool = Path.of(System.getProperty("java.home"), "bin", "keytool").toString()
    val process = ProcessBuilder(keytool, "-genkeypair", "-alias", "server", "-keyalg", "EC", "-dname", "CN=test",
        "-ext", "san=$names", "-storetype", "PKCS12", "-keystore", file.toString(), "-storepass", KEY_PASSWORD)
        .redirectErrorStream(true).start()
    val output = process.inputStream.bufferedReader().readText()
    check(process.waitFor() == 0) { output }
    val store = KeyStore.getInstance(file.toFile(), KEY_PASSWORD.toCharArray())
    val keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm())
        .apply { init(store, KEY_PASSWORD.toCharArray()) }
    val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
    return SSLContext.getInstance("TLS").apply { init(keys.keyManagers, trust.trustManagers, null) }
}
