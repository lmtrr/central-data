package dev.centraldata.sidecar.handlers

import dev.centraldata.sidecar.InvalidParamsException
import net.schmizz.concurrent.Promise
import net.schmizz.sshj.common.LoggerFactory
import net.schmizz.sshj.connection.channel.direct.Session
import net.schmizz.sshj.connection.channel.direct.SessionFactory
import net.schmizz.sshj.sftp.PacketType
import net.schmizz.sshj.sftp.Request
import net.schmizz.sshj.sftp.Response
import net.schmizz.sshj.sftp.SFTPEngine
import net.schmizz.sshj.sftp.SFTPException
import java.io.IOException
import java.lang.reflect.Proxy
import java.net.InetSocketAddress
import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.Future
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

private val IDLE_TIME = Duration.ofMinutes(5)
private val CONNECT_TIME = Duration.ofSeconds(20)
private val REQUEST_TIME = Duration.ofSeconds(30)
private const val ERROR_TAIL_CHARS = 4096
private const val ERROR_WAIT_MS = 1000L
private const val MAX_PORT = 65535
private const val LOGIN_HINT = "The app uses your SSH keys and SSH agent, and cannot ask for a password."

// The first three options are the same as for the tunnels in src-tauri/src/ssh.rs.
// ProFTPD looks up the name of the client before its first answer. Without an answer from DNS, this takes 10 seconds.
private val SSH_OPTIONS = listOf(
    "BatchMode=yes", "ServerAliveInterval=30", "StrictHostKeyChecking=accept-new", "ConnectTimeout=15")

/** Gives the arguments of ssh. The rules for [sshHost] are the same as for the tunnels in src-tauri/src/ssh.rs. */
internal fun sftpArguments(sshHost: String): List<String> {
    val (target, port) = parseDestination(sshHost.trim())
        ?: throw InvalidParamsException("Not a valid SSH host: $sshHost. Use an SSH alias, host, or user@host:port.")
    return SSH_OPTIONS.flatMap { listOf("-o", it) } + port?.let { listOf("-p", "$it") }.orEmpty() +
        listOf("-s", "--", target, "sftp")
}

private fun parseDestination(value: String): Pair<String, Int?>? {
    if (value.startsWith("ssh://")) return value to null
    val address = value.substringAfterLast('@')
    val (host, portText) = splitHostPort(address) ?: return null
    // ssh reads a value that starts with "-" as an option, for example -oProxyCommand.
    if (host.isEmpty() || host.startsWith('-') || value.startsWith('-')) return null
    val target = value.removeSuffix(address) + host
    if (portText == null) return target to null
    val port = portText.toIntOrNull()?.takeIf { it in 1..MAX_PORT } ?: return null
    return target to port
}

private fun splitHostPort(address: String): Pair<String, String?>? {
    if (address.startsWith('[')) {
        if (']' !in address) return null
        val tail = address.substringAfter(']')
        if (tail.isNotEmpty() && !tail.startsWith(':')) return null
        return address.substring(1).substringBefore(']') to tail.drop(1).takeIf { tail.isNotEmpty() }
    }
    // More than one colon is an IPv6 address without brackets.
    if (address.count { it == ':' } != 1) return address to null
    return address.substringBefore(':') to address.substringAfter(':')
}

private fun startSsh(sshHost: String): Process = ProcessBuilder(listOf("ssh") + sftpArguments(sshHost)).start()

/** Reads the error output of a process, because a process stops when the pipe is full. Keeps only the last part. */
internal class ErrorTail(private val process: Process) {
    private val tail = StringBuilder()
    private val reader = Thread(::readAll, "ssh-errors").apply { isDaemon = true; start() }

    fun text(): String {
        reader.join(ERROR_WAIT_MS)
        return synchronized(tail) { tail.toString() }.replace("\r", "").trim()
    }

    private fun readAll() {
        val buffer = CharArray(ERROR_TAIL_CHARS)
        val input = process.errorReader(Charsets.UTF_8)
        try {
            generateSequence { input.read(buffer) }.takeWhile { it >= 0 }.forEach { add(buffer, it) }
        } catch (_: IOException) {
            // The process was stopped.
        }
    }

    private fun add(buffer: CharArray, count: Int) = synchronized(tail) {
        tail.appendRange(buffer, 0, count)
        tail.delete(0, maxOf(0, tail.length - ERROR_TAIL_CHARS))
    }
}

/** Gives the engine of sshj the streams of [process] in place of an SSH channel. The engine uses only these methods. */
private fun processChannel(process: Process): Session = Proxy.newProxyInstance(
    SftpEngine::class.java.classLoader, arrayOf(Session::class.java, Session.Subsystem::class.java),
) { channel, method, _ ->
    when (method.name) {
        "getLoggerFactory" -> LoggerFactory.DEFAULT
        "startSubsystem" -> channel
        "getInputStream" -> process.inputStream
        "getOutputStream" -> process.outputStream
        "getRemoteCharset" -> Charsets.UTF_8
        "close" -> process.destroy()
        else -> throw UnsupportedOperationException(method.name)
    }
} as Session

private class ProcessSessionFactory(private val process: Process) : SessionFactory {
    override fun startSession(): Session = processChannel(process)
    override fun getRemoteSocketAddress(): InetSocketAddress? = null
}

/** An SFTP client on the streams of [process]. Many threads can use it at the same time. */
internal class SftpEngine(private val process: Process, val errors: ErrorTail) : SFTPEngine(ProcessSessionFactory(process)) {
    init {
        timeoutMs = REQUEST_TIME.toMillis().toInt()
    }

    val isAlive: Boolean get() = process.isAlive && reader.isAlive

    // An SFTPException without a status code always means that the connection does not work.
    override fun request(request: Request): Promise<Response, SFTPException> = try {
        super.request(request)
    } catch (e: IOException) {
        throw SFTPException(e)
    }

    /** Sends one request for each path before it waits for the first answer. */
    fun requestAll(type: PacketType, paths: List<String>): List<Promise<Response, SFTPException>> =
        paths.map { request(newRequest(type).putString(it, Charsets.UTF_8)) }

    fun answer(promise: Promise<Response, SFTPException>): Response =
        promise.retrieve(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
}

internal val SFTPException.isConnectionFailure: Boolean get() = statusCode == Response.StatusCode.UNKNOWN

private class ConnectionLostException(message: String, cause: Exception) : RuntimeException(message, cause)

/** Keeps one SFTP connection for each SSH host, and closes it after [idleTime] without a request. */
internal class SftpPool(
    private val idleTime: Duration = IDLE_TIME,
    private val connectTime: Duration = CONNECT_TIME,
    private val clock: () -> Long = System::currentTimeMillis,
    private val start: (sshHost: String) -> Process = ::startSsh,
) {
    private val connections = HashMap<String, Connection>()

    /**
     * Set [repeat] only for an [action] without an effect. It then runs again when an old connection does not work,
     * but not when the user stopped it.
     */
    fun <T> use(sshHost: String, repeat: Boolean, isStopped: () -> Boolean = { false }, action: (SftpEngine) -> T): T {
        val connection = acquire(sshHost)
        val canRepeat = repeat && connection.requests > 1
        try {
            return run(connection, action)
        } catch (e: ConnectionLostException) {
            if (!canRepeat || isStopped()) throw e
        }
        return run(acquire(sshHost), action)
    }

    private fun <T> run(connection: Connection, action: (SftpEngine) -> T): T {
        try {
            val engine = connection.engine()
            return try {
                action(engine)
            } catch (e: SFTPException) {
                if (!e.isConnectionFailure) throw e
                connection.failed = true
                throw ConnectionLostException(lostMessage(connection.sshHost, engine, e), e)
            } catch (e: RuntimeException) {
                if ((e.cause as? SFTPException)?.isConnectionFailure == true) connection.failed = true
                throw e
            }
        } finally {
            release(connection)
        }
    }

    private fun lostMessage(sshHost: String, engine: SftpEngine, e: SFTPException): String {
        if (e.cause is TimeoutException) return "The SSH server $sshHost did not answer in ${REQUEST_TIME.seconds} s."
        return "The SSH connection to $sshHost failed: ${engine.errors.text().ifEmpty { e.message }}"
    }

    @Synchronized
    private fun acquire(sshHost: String): Connection {
        val current = connections[sshHost]
        val connection = current?.takeIf { it.isUsable && !isExpired(it) } ?: Connection(sshHost)
        if (current != null && current !== connection && current.users == 0) current.close()
        connections[sshHost] = connection
        connection.users++
        connection.requests++
        return connection
    }

    // The timer of [release] stops while the computer sleeps, and after the sleep the server can be gone without a message.
    private fun isExpired(connection: Connection): Boolean =
        connection.users == 0 && clock() - connection.unusedSince > idleTime.toMillis()

    @Synchronized
    private fun release(connection: Connection) {
        connection.users--
        if (connection.users > 0) return
        connection.unusedSince = clock()
        if (!connection.isUsable) return remove(connection)
        val requests = connection.requests
        CompletableFuture.delayedExecutor(idleTime.toMillis(), TimeUnit.MILLISECONDS)
            .execute { closeUnused(connection, requests) }
    }

    @Synchronized
    private fun closeUnused(connection: Connection, requests: Int) {
        if (connection.requests == requests) remove(connection)
    }

    private fun remove(connection: Connection) {
        connections.remove(connection.sshHost, connection)
        connection.close()
    }

    private fun open(sshHost: String): SftpEngine {
        val process = start(sshHost)
        val errors = ErrorTail(process)
        try {
            return withDeadline(connectTime, "The SFTP connection to $sshHost did not start in ${connectTime.seconds} s.") {
                SftpEngine(process, errors).apply { init() }
            }
        } catch (e: IOException) {
            val reason = errors.text().ifEmpty { e.message }
            process.destroy()
            throw RuntimeException("The SFTP connection to $sshHost did not start: $reason\n$LOGIN_HINT", e)
        } catch (e: RuntimeException) {
            process.destroy()
            throw e
        }
    }

    /** The lock of the pool guards the counts. */
    private inner class Connection(val sshHost: String) {
        private val opening = FutureTask { open(sshHost) }
        var users = 0
        var requests = 0
        var unusedSince = clock()
        @Volatile var failed = false

        val isUsable: Boolean
            get() = !failed && when (opening.state()) {
                Future.State.RUNNING -> true
                Future.State.SUCCESS -> opening.resultNow().isAlive
                else -> false
            }

        /** The first caller opens the connection, and the others wait for the result. */
        fun engine(): SftpEngine {
            opening.run()
            try {
                return opening.get()
            } catch (e: ExecutionException) {
                throw e.cause ?: e
            }
        }

        fun close() {
            if (opening.state() == Future.State.SUCCESS) opening.resultNow().close()
        }
    }
}
