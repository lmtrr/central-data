package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.Notifier
import dev.centraldata.sidecar.RpcErrorCodes
import dev.centraldata.sidecar.RpcException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import org.apache.commons.io.input.ProxyInputStream
import java.io.InputStream
import java.nio.file.Path
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap

private const val PROGRESS_METHOD = "transfer.progress"
private val PROGRESS_INTERVAL = Duration.ofMillis(250)
internal const val TRANSFER_STOPPED_MESSAGE = "The transfer was stopped."

internal fun registerTransfers(dispatcher: Dispatcher, mapper: ObjectMapper, transfers: Transfers) {
    dispatcher.register(Methods.TRANSFER_CANCEL, RpcHandler { params ->
        mapper.createObjectNode().put("stopped", transfers.stop(params.requireText("id")))
    })
    dispatcher.register(Methods.TRANSFER_CREATE_FOLDER, RpcHandler { params ->
        requireNotNull(params) { "params are required" }
        createLocalFolders(params)
        mapper.createObjectNode()
    })
    dispatcher.register(Methods.TRANSFER_LOCAL_FILES, RpcHandler { params ->
        requireNotNull(params) { "params are required" }
        mapper.valueToTree(localFiles(Path.of(absolutePath(params, "source"))))
    })
}

internal fun transferStopped(message: String = TRANSFER_STOPPED_MESSAGE) =
    RpcException(RpcErrorCodes.TRANSFER_STOPPED, message)

// A stop does not interrupt a request, so an error is a real failure. It must not become the error of the stop.
internal fun <T> Transfers.runDelete(params: JsonNode, delete: (Transfer) -> T): T =
    run(params) { transfer -> runCatching { delete(transfer) } }.getOrThrow()

internal fun deleteStopped(deleted: Long, noun: String = "object") =
    transferStopped("The app deleted $deleted $noun${if (deleted == 1L) "" else "s"} before the stop.")

/** Knows the file transfers that run now. Only a transfer with a `transferId` has progress and can be stopped. */
class Transfers(
    private val mapper: ObjectMapper,
    private val notifier: Notifier = Notifier { _, _ -> },
    private val interval: Duration = PROGRESS_INTERVAL,
) {
    private val running = ConcurrentHashMap<String, Transfer>()

    fun <T> run(params: JsonNode, action: (Transfer) -> T): T {
        val id = params.optionalText("transferId") ?: return action(Transfer())
        val transfer = Transfer(interval) { done, total -> notify(id, done, total) }
        if (running.putIfAbsent(id, transfer) != null) throw InvalidParamsException("The transfer $id runs already.")
        try {
            return action(transfer)
        } catch (e: Throwable) {
            if (!transfer.isStopped || e is RpcException) throw e
            throw transferStopped()
        } finally {
            transfer.end()
            running.remove(id)
        }
    }

    /** Gives false when no such transfer runs. */
    fun stop(id: String): Boolean = running[id]?.stop() ?: false

    private fun notify(id: String, done: Long, total: Long?) =
        notifier.notify(PROGRESS_METHOD, mapper.createObjectNode().put("id", id).put("done", done).put("total", total))
}

/** The progress and the stop of one file transfer. Without [send], nobody can see or stop the transfer. */
class Transfer(
    private val interval: Duration = PROGRESS_INTERVAL,
    private val send: ((done: Long, total: Long?) -> Unit)? = null,
) {
    private var lastSent: Long? = null
    private var ended = false
    private var interruptWork: (() -> Unit)? = null

    /** The number of bytes in the transfer, or null when it is not known. */
    @Volatile var total: Long? = null

    private var done = 0L

    @Volatile var isStopped = false
        private set

    fun checkStop() {
        if (isStopped) throw transferStopped()
    }

    /** After this, a stop has no effect. Use it before the last step, which must be complete or fail with its own error. */
    @Synchronized
    fun refuseStop() {
        checkStop()
        ended = true
    }

    // A retry starts again from zero, so only a larger value is progress.
    @Synchronized
    fun progress(bytes: Long) {
        if (bytes <= done) return
        done = bytes
        if (send == null || ended) return
        val now = System.nanoTime()
        if (lastSent?.let { now - it < interval.toNanos() } == true) return
        lastSent = now
        send.invoke(done, total)
    }

    /** Counts the bytes that a reader takes from [input]. A read fails after a stop. */
    fun counted(input: InputStream): InputStream = object : ProxyInputStream(input) {
        private var count = 0L

        override fun afterRead(n: Int) {
            checkStop()
            if (n > 0) count += n
            progress(count)
        }
    }

    /**
     * Runs [action], which a stop interrupts. The interrupt cannot end a call that waits for a socket,
     * so [abort] must close such a socket. The thread has no interrupt from the stop after this call.
     */
    fun <T> interruptible(abort: () -> Unit = {}, action: () -> T): T {
        val worker = Thread.currentThread()
        allowInterrupt {
            worker.interrupt()
            abort()
        }
        try {
            return action()
        } finally {
            refuseInterrupt()
        }
    }

    @Synchronized
    private fun allowInterrupt(interrupt: () -> Unit) {
        checkStop()
        interruptWork = interrupt
    }

    @Synchronized
    private fun refuseInterrupt() {
        interruptWork = null
        if (isStopped) Thread.interrupted()
    }

    @Synchronized
    internal fun stop(): Boolean {
        if (ended) return false
        if (isStopped) return true
        isStopped = true
        interruptWork?.invoke()
        return true
    }

    /** After this, no notification goes out. */
    @Synchronized
    internal fun end() {
        ended = true
    }
}
