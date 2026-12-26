package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import org.apache.hadoop.hive.metastore.api.ClientCapabilities
import org.apache.hadoop.hive.metastore.api.ClientCapability
import org.apache.hadoop.hive.metastore.api.GetTableRequest
import org.apache.hadoop.hive.metastore.api.MetaException
import org.apache.hadoop.hive.metastore.api.NoSuchObjectException
import org.apache.hadoop.hive.metastore.api.Table
import org.apache.hadoop.hive.metastore.api.ThriftHiveMetastore
import org.apache.thrift.TApplicationException
import org.apache.thrift.TConfiguration
import org.apache.thrift.TException
import org.apache.thrift.protocol.TBinaryProtocol
import org.apache.thrift.protocol.TField
import org.apache.thrift.protocol.TMessage
import org.apache.thrift.protocol.TMessageType
import org.apache.thrift.protocol.TProtocol
import org.apache.thrift.protocol.TProtocolException
import org.apache.thrift.protocol.TProtocolUtil
import org.apache.thrift.protocol.TStruct
import org.apache.thrift.protocol.TType
import org.apache.thrift.transport.TSocket
import org.apache.thrift.transport.TTransportException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

private const val NO_LIMIT: Short = -1
private const val NO_FILTER = ""
private const val MAX_TIMEOUT_SECONDS = 24 * 60 * 60L
internal const val HIVE_MILLIS_PER_SECOND = 1000L
private const val MIN_CONNECT_TIMEOUT_MS = 1000
private const val SUPPORT_LIMIT = "A server that requires Kerberos or TLS is not supported"

private data class MetastoreAddress(val host: String, val port: Int) {
    override fun toString() = "thrift://$host:$port"
}

// java.net.URI gives no host for a name with an underscore, and Docker networks use such names.
private val METASTORE_URI = Regex("""thrift://(\[[0-9a-fA-F:.]+]|[^\s:/@\[\]]+):(\d{1,5})/?""", RegexOption.IGNORE_CASE)
private val PORTS = 1..65535

private fun parseAddresses(uri: String): List<MetastoreAddress> =
    uri.split(',').map { it.trim() }.filter { it.isNotEmpty() }.map(::parseAddress)
        .ifEmpty { throw InvalidParamsException("The metastore URI is empty. Use thrift://host:port") }

private fun parseAddress(uri: String): MetastoreAddress {
    val (host, port) = METASTORE_URI.matchEntire(uri)?.destructured ?: throw invalidUri(uri)
    if (port.toInt() !in PORTS) throw invalidUri(uri)
    return MetastoreAddress(host, port.toInt())
}

private fun invalidUri(uri: String) = InvalidParamsException("Invalid metastore URI: $uri. Use thrift://host:port")

internal fun <T> withMetastore(params: JsonNode?, read: (HiveMetastore) -> T): T {
    val addresses = parseAddresses(params.requireText("uri"))
    val timeoutSec = timeoutSec(params).coerceAtMost(MAX_TIMEOUT_SECONDS)
    val (address, socket) = connect(addresses, (timeoutSec * HIVE_MILLIS_PER_SECOND).toInt())
    return socket.use {
        try {
            val metastore = HiveMetastore(TBinaryProtocol(socket))
            refuseOtherServer(address) { metastore.sendUser() }
            read(metastore)
        } catch (e: TTransportException) {
            throw RuntimeException(transportFailure(e, address, timeoutSec), e)
        } catch (e: TProtocolException) {
            throw RuntimeException("The server at $address did not answer as a Hive Metastore: ${e.message}", e)
        }
    }
}

/** The first bytes of a different server give a text with an impossible length, or a protocol error. */
private fun refuseOtherServer(address: MetastoreAddress, firstCall: () -> Unit) = try {
    firstCall()
} catch (e: TException) {
    val isOtherServer = e is TProtocolException || (e as? TTransportException)?.type == TTransportException.MESSAGE_SIZE_LIMIT
    if (!isOtherServer) throw e
    throw RuntimeException("The server at $address did not answer as a Hive Metastore. Check the port. $SUPPORT_LIMIT", e)
}

// One attempt for each address. All attempts together stay in the timeout.
private fun connect(addresses: List<MetastoreAddress>, timeoutMs: Int): Pair<MetastoreAddress, TSocket> {
    val connectTimeoutMs = (timeoutMs / addresses.size).coerceAtLeast(MIN_CONNECT_TIMEOUT_MS)
    val failures = addresses.map { address ->
        val socket = TSocket(TConfiguration(), address.host, address.port, timeoutMs, connectTimeoutMs)
        try {
            socket.open()
            return address to socket
        } catch (e: TTransportException) {
            socket.close()
            "$address (${connectFailure(e, connectTimeoutMs)})"
        }
    }
    throw RuntimeException("Cannot connect to the Hive Metastore at ${failures.joinToString(", ")}")
}

private fun connectFailure(e: TTransportException, timeoutMs: Int): String = when (val cause = e.cause) {
    is UnknownHostException -> "unknown host"
    is SocketTimeoutException -> "no connection after ${timeoutMs / HIVE_MILLIS_PER_SECOND} s"
    else -> cause?.message ?: e.message ?: "connection failed"
}

private fun transportFailure(e: TTransportException, address: MetastoreAddress, timeoutSec: Long): String {
    if (e.type == TTransportException.TIMED_OUT || e.cause is SocketTimeoutException) {
        return "The Hive Metastore at $address did not answer in $timeoutSec s"
    }
    val reason = (e.cause ?: e).message?.trimEnd('.') ?: "connection closed"
    return "The connection to the Hive Metastore at $address failed: $reason. $SUPPORT_LIMIT"
}

/**
 * Reads the metastore with the generated thrift client.
 * HiveMetaStoreClient puts a catalog prefix in the database names, and servers before Hive 3 do not know the prefix.
 */
internal class HiveMetastore(private val protocol: TProtocol) {
    private val client = ThriftHiveMetastore.Client(protocol)

    fun sendUser() {
        val user = System.getenv("HADOOP_USER_NAME") ?: System.getProperty("user.name")
        try {
            client.set_ugi(user, emptyList())
        } catch (_: TApplicationException) {
            // The user name is optional. The Hive client also continues after this error.
        } catch (_: MetaException) {
        }
    }

    fun databases(): List<String> = client.get_all_databases().sorted()

    fun tables(database: String): List<String> = client.get_all_tables(database).sorted()

    /** Gives null for an old server that cannot count. */
    fun partitionCount(database: String, table: String): Int? = try {
        client.get_num_partitions_by_filter(database, table, NO_FILTER)
    } catch (_: TApplicationException) {
        null
    } catch (_: MetaException) {
        null
    }

    fun partitionNames(database: String, table: String): List<String> =
        client.get_partition_names(database, table, NO_LIMIT)

    fun table(database: String, table: String): Table {
        val request = GetTableRequest(database, table)
        request.capabilities = ClientCapabilities(listOf(ClientCapability.INSERT_ONLY_TABLES))
        return try {
            client.get_table_req(request).table
        } catch (e: TApplicationException) {
            if (e.type != TApplicationException.UNKNOWN_METHOD) throw e
            oldGetTable(database, table)
        }
    }

    // Servers before Hive 2.3 have only get_table, and the Hive 4 client does not contain this call.
    private fun oldGetTable(database: String, table: String): Table {
        protocol.writeMessageBegin(TMessage("get_table", TMessageType.CALL, 0))
        protocol.writeStructBegin(TStruct("get_table_args"))
        writeText("dbname", 1, database)
        writeText("tbl_name", 2, table)
        protocol.writeFieldStop()
        protocol.writeStructEnd()
        protocol.writeMessageEnd()
        protocol.transport.flush()
        return readOldTable()
    }

    private fun writeText(name: String, id: Short, value: String) {
        protocol.writeFieldBegin(TField(name, TType.STRING, id))
        protocol.writeString(value)
        protocol.writeFieldEnd()
    }

    // Reads the full reply, because the next call uses the same connection.
    private fun readOldTable(): Table {
        if (protocol.readMessageBegin().type == TMessageType.EXCEPTION) throw TApplicationException.readFrom(protocol)
        var table: Table? = null
        var failure: TException? = null
        protocol.readStructBegin()
        while (true) {
            val field = protocol.readFieldBegin()
            if (field.type == TType.STOP) break
            when (field.id.toInt()) {
                0 -> table = Table().also { it.read(protocol) }
                1 -> failure = MetaException().also { it.read(protocol) }
                2 -> failure = NoSuchObjectException().also { it.read(protocol) }
                else -> TProtocolUtil.skip(protocol, field.type)
            }
            protocol.readFieldEnd()
        }
        protocol.readStructEnd()
        protocol.readMessageEnd()
        return table ?: throw failure
            ?: TApplicationException(TApplicationException.MISSING_RESULT, "The metastore gave no table")
    }
}
