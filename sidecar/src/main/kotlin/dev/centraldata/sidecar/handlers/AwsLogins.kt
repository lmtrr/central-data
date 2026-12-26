package dev.centraldata.sidecar.handlers

import software.amazon.awssdk.auth.credentials.AwsCredentialsProvider
import software.amazon.awssdk.auth.credentials.DefaultCredentialsProvider
import software.amazon.awssdk.auth.credentials.ProfileCredentialsProvider
import software.amazon.awssdk.profiles.ProfileFileSupplier
import java.nio.file.NoSuchFileException
import java.util.concurrent.ConcurrentHashMap

private const val DEFAULT_LOGIN = ""
private const val NO_CREDENTIALS_IN_FILE = "Profile file contained no credentials"

/**
 * The logins of the AWS profiles. A profile with a role, SSO or a program can need seconds for a login, and the download
 * of a folder has one request for each file. A provider keeps its keys until they end, and it sees a change of the file.
 */
internal object AwsLogins {
    private val providers = ConcurrentHashMap<String, AwsCredentialsProvider>()

    fun of(profile: String?): AwsCredentialsProvider {
        val provider = providers.computeIfAbsent(profile ?: DEFAULT_LOGIN) {
            // Without this supplier, a provider keeps the first content of the file.
            val files = ProfileFileSupplier.defaultSupplier()
            if (profile == null) DefaultCredentialsProvider.builder().profileFile(files).build()
            else ProfileCredentialsProvider.builder().profileName(profile).profileFile(files).build()
        }
        if (profile == null) return provider
        try {
            provider.resolveCredentials()
            return provider
        } catch (e: RuntimeException) {
            forget(provider)
            throw RuntimeException("The AWS profile \"$profile\" has no usable credentials. ${reason(e)}", e)
        }
    }

    /** The next request logs in again. Other requests can still use the provider, so this does not close it. */
    fun forget(provider: AwsCredentialsProvider) {
        providers.values.remove(provider)
    }

    private fun reason(e: RuntimeException): String {
        val cause = generateSequence<Throwable>(e) { it.cause }.last()
        // Without a login, the file of the SSO session does not exist.
        val isMissing = cause is NoSuchFileException || cause.message.orEmpty().startsWith(NO_CREDENTIALS_IN_FILE)
        return cause.message?.trim()?.takeUnless { isMissing } ?: "Check its name, or sign in to it."
    }
}
