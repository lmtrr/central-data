package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import org.apache.kafka.clients.CommonClientConfigs
import org.apache.kafka.clients.admin.Admin
import org.apache.kafka.clients.admin.DescribeClusterOptions
import org.apache.kafka.clients.consumer.Consumer
import org.apache.kafka.clients.consumer.ConsumerConfig
import org.apache.kafka.clients.consumer.KafkaConsumer
import org.apache.kafka.common.KafkaException
import org.apache.kafka.common.config.ConfigException
import org.apache.kafka.common.config.SaslConfigs
import org.apache.kafka.common.errors.GroupAuthorizationException
import org.apache.kafka.common.errors.SaslAuthenticationException
import org.apache.kafka.common.errors.SslAuthenticationException
import org.apache.kafka.common.errors.TimeoutException
import org.apache.kafka.common.errors.TopicAuthorizationException
import org.apache.kafka.common.serialization.ByteArrayDeserializer
import java.time.Duration

private const val PLAIN_MODULE = "org.apache.kafka.common.security.plain.PlainLoginModule"
private const val SCRAM_MODULE = "org.apache.kafka.common.security.scram.ScramLoginModule"
private val LOGIN_MODULES = mapOf(
    "PLAIN" to PLAIN_MODULE,
    "SCRAM-SHA-256" to SCRAM_MODULE,
    "SCRAM-SHA-512" to SCRAM_MODULE,
)
private const val MAX_TIMEOUT_SECONDS = 3600L
private val CONNECT_TIMEOUT = Duration.ofSeconds(20)
internal val CLOSE_TIMEOUT = Duration.ofSeconds(1)
private const val FETCH_MAX_BYTES = 16 * 1024 * 1024
// close() waits for the open prefetch, so the default of 500 ms makes each read slower.
private const val FETCH_MAX_WAIT_MS = 100
// The start of the error of the Kafka client when the system knows none of the host names.
private const val UNKNOWN_HOSTS = "No resolvable bootstrap urls"

// This is not a data class, because toString() must not show the password.
internal class KafkaSettings(
    val bootstrapServers: String,
    private val tls: Boolean,
    private val sasl: Sasl?,
    timeoutSec: Long,
) {
    class Sasl(val mechanism: String, val username: String, val password: String)

    val timeout: Duration = Duration.ofSeconds(timeoutSec.coerceIn(1, MAX_TIMEOUT_SECONDS))
    val connectTimeout: Duration = minOf(timeout, CONNECT_TIMEOUT)

    fun clientProperties(): Map<String, Any> {
        val timeoutMs = timeout.toMillis().toInt()
        val common = mapOf(
            CommonClientConfigs.BOOTSTRAP_SERVERS_CONFIG to bootstrapServers,
            CommonClientConfigs.SECURITY_PROTOCOL_CONFIG to securityProtocol(),
            CommonClientConfigs.REQUEST_TIMEOUT_MS_CONFIG to timeoutMs,
            CommonClientConfigs.DEFAULT_API_TIMEOUT_MS_CONFIG to timeoutMs,
        )
        if (sasl == null) return common
        return common + mapOf(
            SaslConfigs.SASL_MECHANISM to sasl.mechanism,
            SaslConfigs.SASL_JAAS_CONFIG to "${LOGIN_MODULES.getValue(sasl.mechanism)} required " +
                "username=${jaasQuote(sasl.username)} password=${jaasQuote(sasl.password)};",
        )
    }

    fun consumerProperties(): Map<String, Any> = clientProperties() + mapOf(
        ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG to ByteArrayDeserializer::class.java,
        ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG to ByteArrayDeserializer::class.java,
        ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG to false,
        ConsumerConfig.ISOLATION_LEVEL_CONFIG to "read_uncommitted",
        ConsumerConfig.AUTO_OFFSET_RESET_CONFIG to "earliest",
        // A read of an unknown topic must not create the topic.
        ConsumerConfig.ALLOW_AUTO_CREATE_TOPICS_CONFIG to false,
        ConsumerConfig.FETCH_MAX_BYTES_CONFIG to FETCH_MAX_BYTES,
        ConsumerConfig.FETCH_MAX_WAIT_MS_CONFIG to FETCH_MAX_WAIT_MS,
    )

    fun <T> withAdmin(read: (Admin) -> T): T = connect {
        val admin = Admin.create(clientProperties())
        try {
            val options = DescribeClusterOptions().timeoutMs(connectTimeout.toMillis().toInt())
            admin.describeCluster(options).nodes().await()
            read(admin)
        } finally {
            admin.close(CLOSE_TIMEOUT)
        }
    }

    fun <T> withConsumer(read: (Consumer<ByteArray, ByteArray>) -> T): T = connect {
        val consumer = KafkaConsumer<ByteArray, ByteArray>(consumerProperties())
        try {
            read(consumer)
        } finally {
            consumer.close(CLOSE_TIMEOUT)
        }
    }

    private fun securityProtocol(): String = when {
        sasl != null -> if (tls) "SASL_SSL" else "SASL_PLAINTEXT"
        else -> if (tls) "SSL" else "PLAINTEXT"
    }

    /** Runs [call], which starts a Kafka client. */
    fun <T> connect(call: () -> T): T {
        requireKafkaServer(bootstrapServers, tls)
        return translateErrors(call)
    }

    fun <T> translateErrors(call: () -> T): T = try {
        call()
    } catch (e: TimeoutException) {
        throw RuntimeException(
            "Kafka at $bootstrapServers did not answer in time. " +
                "Check the address, the port, and the TLS and SASL settings of the connection.")
    } catch (e: SaslAuthenticationException) {
        throw RuntimeException("Kafka refused the SASL login: ${e.message}")
    } catch (e: SslAuthenticationException) {
        throw RuntimeException(certificateMessage(e, bootstrapServers) ?: "The TLS connection to Kafka failed: ${e.cause?.message ?: e.message}")
    } catch (e: GroupAuthorizationException) {
        throw RuntimeException("Kafka does not let this user read this group")
    } catch (e: TopicAuthorizationException) {
        throw RuntimeException("Kafka does not let this user read this topic")
    } catch (e: KafkaException) {
        val configError = generateSequence<Throwable>(e) { it.cause }.firstOrNull { it is ConfigException }
        if (configError?.message?.startsWith(UNKNOWN_HOSTS) == true) {
            throw RuntimeException("Cannot find the host of Kafka at $bootstrapServers. Check the name and the network, for example the VPN.")
        }
        if (configError != null) throw InvalidParamsException(configError.message ?: "Invalid Kafka settings")
        throw RuntimeException(e.message ?: e.javaClass.simpleName)
    }

    companion object {
        fun from(params: JsonNode?): KafkaSettings = KafkaSettings(
            bootstrapServers = params.requireText("bootstrapServers"),
            tls = params?.get("tls")?.asBoolean() == true,
            sasl = sasl(params),
            timeoutSec = timeoutSec(params),
        )

        private fun sasl(params: JsonNode?): Sasl? {
            val mechanism = params.optionalText("saslMechanism") ?: return null
            if (mechanism !in LOGIN_MODULES) {
                throw InvalidParamsException("saslMechanism must be one of ${LOGIN_MODULES.keys.joinToString()}")
            }
            val username = params.optionalText("username")
            val password = params.optionalText("password")
            if (username == null || password == null) {
                throw InvalidParamsException("SASL $mechanism needs a user name and a password")
            }
            return Sasl(mechanism, username, password)
        }
    }
}

// The JAAS parser ends a quoted text at a line break, so a line break needs an escape too.
private fun jaasQuote(text: String): String {
    val escaped = text.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "\\r")
    return "\"$escaped\""
}
