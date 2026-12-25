package dev.centraldata.sidecar.handlers

import java.net.http.HttpResponse
import java.net.http.HttpTimeoutException
import java.nio.ByteBuffer
import java.time.Duration
import java.util.concurrent.CompletionStage
import java.util.concurrent.Flow
import java.util.concurrent.Future
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** An answer that sends data can take longer than this. The limit is for the time without data. */
internal val STALL_LIMIT: Duration = Duration.ofSeconds(60)

internal val stallTimer = ScheduledThreadPoolExecutor(1) { task -> Thread(task, "stall-limit").apply { isDaemon = true } }
    // A cancelled check would keep the data of its answer in memory until the limit.
    .apply { removeOnCancelPolicy = true }

internal class StalledAnswerException(limit: Duration) : HttpTimeoutException("The server sent no data for ${limit.toSeconds()} s")

/** The time limit of the Java 21 client ends when the headers arrive. This one is for the body. */
internal fun <T> HttpResponse.BodyHandler<T>.withStallLimit(limit: Duration = STALL_LIMIT) =
    HttpResponse.BodyHandler { info -> StallLimitedSubscriber(apply(info), limit) }

private class StallLimitedSubscriber<T>(private val inner: HttpResponse.BodySubscriber<T>, private val limit: Duration) :
    HttpResponse.BodySubscriber<T> {
    private lateinit var subscription: Flow.Subscription
    // A reader that is slow asks for no data, and then the server is not the cause of the wait.
    private var demand = 0L
    private var waitsSince = 0L
    private var isEnded = false
    private var nextCheck: Future<*>? = null

    override fun getBody(): CompletionStage<T> = inner.body

    override fun onSubscribe(subscription: Flow.Subscription) {
        this.subscription = subscription
        schedule(limit.toNanos())
        inner.onSubscribe(object : Flow.Subscription {
            override fun request(n: Long) {
                addDemand(n)
                subscription.request(n)
            }

            override fun cancel() {
                end()
                subscription.cancel()
            }
        })
    }

    override fun onNext(item: List<ByteBuffer>) {
        if (takeDemand()) inner.onNext(item)
    }

    override fun onError(throwable: Throwable) {
        if (end()) inner.onError(throwable)
    }

    override fun onComplete() {
        if (end()) inner.onComplete()
    }

    @Synchronized
    private fun addDemand(n: Long) {
        if (demand == 0L) waitsSince = System.nanoTime()
        demand = if (n > Long.MAX_VALUE - demand) Long.MAX_VALUE else demand + n
    }

    /** Gives false after the end. */
    @Synchronized
    private fun takeDemand(): Boolean {
        demand--
        waitsSince = System.nanoTime()
        return !isEnded
    }

    /** Gives false when the answer ended before. */
    @Synchronized
    private fun end(): Boolean {
        nextCheck?.cancel(false)
        return !isEnded.also { isEnded = true }
    }

    /** The time until the limit, or null after the end. */
    @Synchronized
    private fun remainingNanos(): Long? = when {
        isEnded -> null
        demand == 0L -> limit.toNanos()
        else -> limit.toNanos() - (System.nanoTime() - waitsSince)
    }

    @Synchronized
    private fun schedule(nanos: Long) {
        if (!isEnded) nextCheck = stallTimer.schedule(::check, nanos, TimeUnit.NANOSECONDS)
    }

    private fun check() {
        val remaining = remainingNanos() ?: return
        if (remaining > 0) return schedule(remaining)
        if (!end()) return
        inner.onError(StalledAnswerException(limit))
        // The client reports the cancel as an error too, so this is the last step.
        subscription.cancel()
    }
}
