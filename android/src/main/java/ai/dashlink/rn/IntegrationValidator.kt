package ai.dashlink.rn

import android.annotation.TargetApi
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.content.pm.verify.domain.DomainVerificationManager
import android.content.pm.verify.domain.DomainVerificationUserState
import android.net.Uri
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Phase 2 (G3) debug-only integration validator for the React Native bridge.
 *
 * Mirrors the native Dashlink Android `validateIntegration()` checks and check
 * ids (spec v3.1 section 5) and is implemented inside the bridge so it builds
 * and runs against the published native Dashlink Android 1.1.0, which does not
 * ship the G3 API yet.
 *
 * Checks run in parallel with a 5 s per-check timeout and a <= 10 s overall
 * budget. It only reads local app state and GETs `/.well-known/assetlinks.json`
 * and `/_dl/validate`; it never calls a resolve or analytics endpoint.
 */
internal class IntegrationValidator(
    private val environment: Environment,
    private val httpClient: HttpClient = UrlConnectionHttpClient(),
    private val perCheckTimeoutMs: Long = PER_CHECK_TIMEOUT_MS,
    private val totalTimeoutMs: Long = TOTAL_TIMEOUT_MS,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
    interface Environment {
        val packageName: String
        val sdkInt: Int
        fun hasHttpsViewIntentFilter(host: String): Boolean
        fun isDomainVerifiedApi31(host: String): Boolean
        fun signingCertSha256Fingerprints(): Set<String>
    }

    data class Check(val id: String, val status: String, val message: String, val fix: String?)

    data class Report(val passed: Boolean, val checks: List<Check>)

    sealed class HttpResult {
        data class Response(val statusCode: Int, val contentType: String?, val body: String) : HttpResult()
        data class Failure(val message: String, val cause: Throwable? = null) : HttpResult()
    }

    interface HttpClient {
        fun get(url: String, headers: Map<String, String>, timeoutMs: Int): HttpResult
        fun headOrGet(url: String, timeoutMs: Int): HttpResult
    }

    private data class ServerValidationOutcome(
        val keyCheck: Check,
        val featuresCheck: Check,
        val serverCreateEnabled: Boolean,
        val serverProbabilisticEnabled: Boolean,
    )

    fun validate(apiKey: String?, configuredHosts: Collection<String>): Report {
        val normalizedHosts = configuredHosts
            .map { normalizeHost(it) }
            .filter { it.isNotEmpty() }
            .distinct()
            .sorted()
        val deadlineMs = clockMs() + totalTimeoutMs
        val executor = Executors.newFixedThreadPool(5) { r ->
            Thread(r, "dashlink-rn-validate").apply { isDaemon = true }
        }
        try {
            val keyCheck = checkKeyPresent(apiKey)
            val keyValid = keyCheck.status == PASS

            val intentFuture = executor.submit(Callable { checkManifestIntentFilter(normalizedHosts) })
            val domainFuture = executor.submit(Callable { checkDomainVerified(normalizedHosts) })
            val assocFuture = executor.submit(Callable { checkAssociationFile(normalizedHosts) })
            val serverFuture = executor.submit(Callable { checkServer(apiKey, keyValid, normalizedHosts) })
            val networkFuture = executor.submit(Callable { checkNetwork(normalizedHosts) })

            val intentCheck = awaitFuture(
                intentFuture, deadlineMs,
                Check(ID_MANIFEST_INTENT_FILTER, WARN, "Intent-filter check timed out",
                    "Retry validateIntegration() and verify AndroidManifest.xml https ACTION_VIEW intent-filters."),
            )
            val domainCheck = awaitFuture(
                domainFuture, deadlineMs,
                Check(ID_DOMAIN_VERIFIED, WARN, "Domain verification check timed out",
                    "Retry validateIntegration() or check App Links status with adb shell pm get-app-links."),
            )
            val assocCheck = awaitFuture(
                assocFuture, deadlineMs,
                Check(ID_ASSOCIATION_FILE, WARN, "assetlinks.json check timed out",
                    "Check network connectivity and ensure https://<host>/.well-known/assetlinks.json responds within 5 s."),
            )
            val serverOutcome = awaitFuture(
                serverFuture, deadlineMs,
                ServerValidationOutcome(
                    Check(ID_SERVER_KEY, WARN, "Server key validation timed out",
                        "Check network connectivity to your Dynamic Link host and retry validateIntegration()."),
                    Check(ID_SERVER_FEATURES, INFO, "Server feature flags unavailable (timed out)",
                        "Ensure your Dynamic Link host is reachable and retry validateIntegration()."),
                    false, false,
                ),
            )
            val networkCheck = awaitFuture(
                networkFuture, deadlineMs,
                Check(ID_NETWORK, WARN, "Network reachability check timed out",
                    "Check internet connectivity, DNS, and firewall rules for your Dynamic Link host."),
            )
            val hostsCheck = checkHostsSet(
                normalizedHosts,
                serverOutcome.serverCreateEnabled,
                serverOutcome.serverProbabilisticEnabled,
            )

            val checks = listOf(
                keyCheck,
                hostsCheck,
                intentCheck,
                domainCheck,
                assocCheck,
                serverOutcome.keyCheck,
                serverOutcome.featuresCheck,
                networkCheck,
            )
            return Report(passed = checks.none { it.status == FAIL }, checks = checks)
        } finally {
            executor.shutdownNow()
        }
    }

    private fun <T> awaitFuture(future: Future<T>, deadlineMs: Long, timeoutCheck: T): T {
        val remaining = (deadlineMs - clockMs()).coerceAtLeast(1L)
        val waitMs = minOf(perCheckTimeoutMs, remaining)
        return try {
            future.get(waitMs, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            future.cancel(true)
            timeoutCheck
        } catch (_: Exception) {
            future.cancel(true)
            timeoutCheck
        }
    }

    private fun checkKeyPresent(apiKey: String?): Check {
        val trimmed = apiKey?.trim().orEmpty()
        return if (trimmed.startsWith(KEY_PREFIX) && trimmed.length > KEY_PREFIX.length) {
            Check(ID_KEY_PRESENT, PASS, "Dynamic Link API key configured (${BridgeLogger.maskApiKey(trimmed)})", null)
        } else {
            Check(ID_KEY_PRESENT, FAIL, "API key is missing or does not start with 'dlk_sdk_'",
                "Call Dashlink.configure(\"dlk_sdk_...\") with a Dynamic Link SDK key from the Dashlink dashboard.")
        }
    }

    private fun checkHostsSet(hosts: List<String>, serverCreateEnabled: Boolean, serverProbabilisticEnabled: Boolean): Check {
        if (hosts.isNotEmpty()) {
            return Check(ID_HOSTS_SET, PASS, "Configured ${hosts.size} Dynamic Link host(s): ${hosts.joinToString(", ")}", null)
        }
        return if (serverCreateEnabled || serverProbabilisticEnabled) {
            Check(ID_HOSTS_SET, FAIL,
                "No Dynamic Link hosts configured while server-side create or probabilistic matching is enabled",
                "Call Dashlink.setDynamicLinkHosts([\"yourbrand.dshl.in\"]) with your Dynamic Link domain.")
        } else {
            Check(ID_HOSTS_SET, WARN, "No Dynamic Link hosts configured (any https URL will be matched)",
                "Call Dashlink.setDynamicLinkHosts([\"yourbrand.dshl.in\"]) to restrict link handling to your domains.")
        }
    }

    private fun checkManifestIntentFilter(hosts: List<String>): Check {
        if (hosts.isEmpty()) {
            return Check(ID_MANIFEST_INTENT_FILTER, WARN, "No Dynamic Link hosts configured to check manifest intent-filters",
                "Call Dashlink.setDynamicLinkHosts(...) and declare an https ACTION_VIEW intent-filter in AndroidManifest.xml.")
        }
        val missing = hosts.filter { host ->
            try {
                !environment.hasHttpsViewIntentFilter(host)
            } catch (_: Exception) {
                true
            }
        }
        return if (missing.isEmpty()) {
            Check(ID_MANIFEST_INTENT_FILTER, PASS, "Found https ACTION_VIEW intent-filter for all ${hosts.size} host(s)", null)
        } else {
            Check(ID_MANIFEST_INTENT_FILTER, FAIL,
                "No https ACTION_VIEW intent-filter found for host(s): ${missing.joinToString(", ")}",
                "Add an <intent-filter android:autoVerify=\"true\"> with ACTION_VIEW, CATEGORY_DEFAULT, CATEGORY_BROWSABLE, and https host in AndroidManifest.xml.")
        }
    }

    private fun checkDomainVerified(hosts: List<String>): Check {
        if (environment.sdkInt < Build.VERSION_CODES.S) {
            return Check(ID_DOMAIN_VERIFIED, INFO, "verification state not readable below API 31",
                "Test on Android 12+ (API 31+) or verify App Links manually with adb.")
        }
        if (hosts.isEmpty()) {
            return Check(ID_DOMAIN_VERIFIED, WARN, "No Dynamic Link hosts configured to check App Links domain verification",
                "Call Dashlink.setDynamicLinkHosts(...) with your Dynamic Link domains.")
        }
        val unverified = hosts.filter { host ->
            try {
                !environment.isDomainVerifiedApi31(host)
            } catch (_: Exception) {
                true
            }
        }
        return if (unverified.isEmpty()) {
            Check(ID_DOMAIN_VERIFIED, PASS, "All ${hosts.size} host(s) are verified by Android App Links", null)
        } else {
            Check(ID_DOMAIN_VERIFIED, FAIL, "App Links domain not verified for host(s): ${unverified.joinToString(", ")}",
                "Ensure android:autoVerify=\"true\" and a valid /.well-known/assetlinks.json, then run adb shell pm verify-app-links --re-verify ${environment.packageName}.")
        }
    }

    private fun checkAssociationFile(hosts: List<String>): Check {
        if (hosts.isEmpty()) {
            return Check(ID_ASSOCIATION_FILE, WARN, "No Dynamic Link hosts configured to verify assetlinks.json",
                "Call Dashlink.setDynamicLinkHosts(...) with your Dynamic Link domains.")
        }
        val pkg = environment.packageName
        val appCerts = try {
            environment.signingCertSha256Fingerprints().map { normalizeFingerprint(it) }.filter { it.isNotEmpty() }.toSet()
        } catch (_: Exception) {
            emptySet()
        }

        val unreachable = mutableListOf<String>()
        val missingPackage = mutableListOf<String>()
        val certMismatch = mutableListOf<String>()
        val invalidFile = mutableListOf<String>()

        for (host in hosts) {
            val url = "https://$host/.well-known/assetlinks.json"
            when (val res = httpClient.get(url, defaultHeaders(null), perCheckTimeoutMs.toInt())) {
                is HttpResult.Failure -> unreachable.add(host)
                is HttpResult.Response -> {
                    if (res.statusCode !in 200..299) {
                        invalidFile.add("$host (HTTP ${res.statusCode})")
                        continue
                    }
                    when (evaluateAssetLinks(res.body, pkg, appCerts)) {
                        AssetLinksMatch.MATCHED -> Unit
                        AssetLinksMatch.INVALID_JSON -> invalidFile.add("$host (invalid JSON)")
                        AssetLinksMatch.PACKAGE_MISSING -> missingPackage.add(host)
                        AssetLinksMatch.CERT_MISMATCH -> certMismatch.add(host)
                    }
                }
            }
        }

        if (invalidFile.isNotEmpty()) {
            return Check(ID_ASSOCIATION_FILE, FAIL, "assetlinks.json missing or invalid on host(s): ${invalidFile.joinToString(", ")}",
                "Configure Android App Links (package name and SHA-256 fingerprint) in the Dashlink dashboard.")
        }
        if (missingPackage.isNotEmpty()) {
            return Check(ID_ASSOCIATION_FILE, FAIL, "Package '$pkg' not found in assetlinks.json on host(s): ${missingPackage.joinToString(", ")}",
                "Add Android package '$pkg' and its SHA-256 signing certificate in the Dashlink dashboard.")
        }
        if (certMismatch.isNotEmpty()) {
            return Check(ID_ASSOCIATION_FILE, FAIL,
                "Signing certificate SHA-256 mismatch in assetlinks.json on host(s): ${certMismatch.joinToString(", ")}",
                "Update the Android SHA-256 signing certificate fingerprint in the Dashlink dashboard to match this build.")
        }
        if (unreachable.isNotEmpty()) {
            return Check(ID_ASSOCIATION_FILE, WARN, "Could not reach /.well-known/assetlinks.json on host(s): ${unreachable.joinToString(", ")}",
                "Check network connectivity and ensure https://<host>/.well-known/assetlinks.json is publicly accessible.")
        }
        return Check(ID_ASSOCIATION_FILE, PASS,
            "assetlinks.json matches package '$pkg' and signing certificate on all ${hosts.size} host(s)", null)
    }

    private fun notRunServerOutcome(): ServerValidationOutcome = ServerValidationOutcome(
        Check(ID_SERVER_KEY, INFO, "not run — fix key.present",
            "Configure a valid dlk_sdk_ API key first, then re-run validateIntegration()."),
        Check(ID_SERVER_FEATURES, INFO, "not run — fix key.present",
            "Configure a valid dlk_sdk_ API key first, then re-run validateIntegration()."),
        false, false,
    )

    private fun checkServer(apiKey: String?, keyPresentValid: Boolean, hosts: List<String>): ServerValidationOutcome {
        // A missing or wrong-prefix key is reported by key.present only and is never sent to the server (AC-G3-3).
        if (!keyPresentValid) return notRunServerOutcome()

        val probeHosts = if (hosts.isNotEmpty()) hosts else listOf(DEFAULT_HOST)
        val hasConfiguredHosts = hosts.isNotEmpty()
        val key = apiKey?.trim().orEmpty()

        var anyCreateEnabled = false
        var anyProbEnabled = false
        var probWindowS: Int? = null
        var sawFeatures = false
        var unsupportedByEdge = false

        val authFailed = mutableListOf<String>()
        val orgMismatch = mutableListOf<String>()
        val inactiveKey = mutableListOf<String>()
        val nonDynamicDomain = mutableListOf<String>()
        val notOk = mutableListOf<String>()
        val unreachable = mutableListOf<String>()

        for (host in probeHosts) {
            val url = "https://$host/_dl/validate"
            when (val res = httpClient.get(url, defaultHeaders(key), perCheckTimeoutMs.toInt())) {
                is HttpResult.Failure -> unreachable.add(host)
                is HttpResult.Response -> {
                    if (res.statusCode == 404 && !looksLikeJsonObject(res.body, res.contentType)) {
                        unsupportedByEdge = true
                        continue
                    }
                    if (res.statusCode == 401 || res.statusCode == 403) {
                        authFailed.add("$host (HTTP ${res.statusCode})")
                        continue
                    }
                    if (res.statusCode !in 200..299) {
                        unreachable.add("$host (HTTP ${res.statusCode})")
                        continue
                    }
                    val json = try {
                        JSONObject(res.body)
                    } catch (_: Exception) {
                        unsupportedByEdge = true
                        continue
                    }

                    val createEnabled = json.optBoolean("create_enabled", false)
                    val probObj = json.optJSONObject("probabilistic")
                    val probEnabled = probObj?.optBoolean("enabled", false) ?: false
                    if (probObj != null && probObj.has("window_s")) {
                        probWindowS = probObj.optInt("window_s")
                    }
                    anyCreateEnabled = anyCreateEnabled || createEnabled
                    anyProbEnabled = anyProbEnabled || probEnabled
                    sawFeatures = true

                    if (hasConfiguredHosts) {
                        val ok = json.optBoolean("ok", false)
                        val orgMatched = if (json.has("organization_matched")) json.optBoolean("organization_matched", false) else true
                        val keyStatus = json.optString("key_status", "")
                        val domainIsDynamic = json.optBoolean("domain_is_dynamic_link", false)
                        if (!orgMatched) {
                            orgMismatch.add(host)
                        } else if (!keyStatus.equals("active", ignoreCase = true)) {
                            inactiveKey.add("$host (status=$keyStatus)")
                        } else if (!domainIsDynamic) {
                            nonDynamicDomain.add(host)
                        } else if (!ok) {
                            notOk.add(host)
                        }
                    }
                }
            }
        }

        val keyCheck = when {
            authFailed.isNotEmpty() -> Check(ID_SERVER_KEY, FAIL, "API key rejected by server on ${authFailed.joinToString(", ")}",
                "Verify your dlk_sdk_ API key is active and valid in the Dashlink dashboard.")
            orgMismatch.isNotEmpty() -> Check(ID_SERVER_KEY, FAIL, "API key organization does not match host(s): ${orgMismatch.joinToString(", ")}",
                "Use a dlk_sdk_ API key from the same Dashlink organization that owns the configured host.")
            inactiveKey.isNotEmpty() -> Check(ID_SERVER_KEY, FAIL, "API key is not active on ${inactiveKey.joinToString(", ")}",
                "Generate or reactivate a dlk_sdk_ API key in the Dashlink dashboard.")
            nonDynamicDomain.isNotEmpty() -> Check(ID_SERVER_KEY, FAIL, "Host(s) are not configured as Dynamic Link domains: ${nonDynamicDomain.joinToString(", ")}",
                "Enable Dynamic Links for the domain in the Dashlink dashboard.")
            notOk.isNotEmpty() -> Check(ID_SERVER_KEY, FAIL, "Server validation returned ok=false on host(s): ${notOk.joinToString(", ")}",
                "Check your API key and Dynamic Link domain configuration in the Dashlink dashboard.")
            unsupportedByEdge -> Check(ID_SERVER_KEY, INFO, "unsupported by edge (/_dl/validate returned 404)",
                "Upgrade the Dashlink edge deployment to enable /_dl/validate.")
            unreachable.isNotEmpty() -> Check(ID_SERVER_KEY, WARN, "Could not reach /_dl/validate on ${unreachable.joinToString(", ")}",
                "Check network connectivity to your Dynamic Link host and retry validateIntegration().")
            !hasConfiguredHosts -> Check(ID_SERVER_KEY, WARN, "No Dynamic Link hosts configured; host-to-organization match not verified",
                "Call Dashlink.setDynamicLinkHosts(...) to validate your API key against your Dynamic Link domain.")
            else -> Check(ID_SERVER_KEY, PASS, "API key is active and matched to organization for all ${hosts.size} host(s)", null)
        }

        val featuresCheck = if (sawFeatures) {
            val windowSuffix = probWindowS?.let { ", window_s=$it" }.orEmpty()
            Check(ID_SERVER_FEATURES, INFO, "create_enabled=$anyCreateEnabled, probabilistic.enabled=$anyProbEnabled$windowSuffix",
                "Configure SDK link creation and probabilistic matching in the Dashlink dashboard.")
        } else {
            Check(ID_SERVER_FEATURES, INFO, "Server feature flags unavailable (/_dl/validate unsupported or unreachable)",
                "Ensure your Dynamic Link host is reachable and running an edge version that supports /_dl/validate.")
        }

        return ServerValidationOutcome(keyCheck, featuresCheck, anyCreateEnabled, anyProbEnabled)
    }

    private fun checkNetwork(hosts: List<String>): Check {
        val probeHosts = if (hosts.isNotEmpty()) hosts else listOf(DEFAULT_HOST)
        val unreachable = mutableListOf<String>()
        for (host in probeHosts) {
            val url = "https://$host/.well-known/assetlinks.json"
            when (httpClient.headOrGet(url, perCheckTimeoutMs.toInt())) {
                is HttpResult.Response -> Unit
                is HttpResult.Failure -> unreachable.add(host)
            }
        }
        return if (unreachable.isEmpty()) {
            Check(ID_NETWORK, PASS, "All ${probeHosts.size} host(s) reachable over HTTPS", null)
        } else {
            Check(ID_NETWORK, WARN, "Host(s) unreachable within timeout: ${unreachable.joinToString(", ")}",
                "Check internet connectivity, DNS, and firewall rules for your Dynamic Link host.")
        }
    }

    private fun defaultHeaders(apiKey: String?): Map<String, String> {
        val headers = linkedMapOf(
            "Accept" to "application/json",
            "User-Agent" to "DashlinkReactNative/$BRIDGE_SDK_VERSION",
        )
        if (!apiKey.isNullOrBlank()) headers["X-API-Key"] = apiKey
        return headers
    }

    internal enum class AssetLinksMatch { MATCHED, INVALID_JSON, PACKAGE_MISSING, CERT_MISMATCH }

    internal class AndroidEnvironment(context: Context) : Environment {
        private val appContext = context.applicationContext

        override val packageName: String
            get() = appContext.packageName

        override val sdkInt: Int
            get() = Build.VERSION.SDK_INT

        override fun hasHttpsViewIntentFilter(host: String): Boolean {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://$host/")).setPackage(appContext.packageName)
            val pm = appContext.packageManager
            val resolved = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0L))
            } else {
                @Suppress("DEPRECATION")
                pm.queryIntentActivities(intent, 0)
            }
            return resolved.isNotEmpty()
        }

        override fun isDomainVerifiedApi31(host: String): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
            return isDomainVerifiedS(host)
        }

        @TargetApi(Build.VERSION_CODES.S)
        private fun isDomainVerifiedS(host: String): Boolean {
            return try {
                val manager = appContext.getSystemService(DomainVerificationManager::class.java) ?: return false
                val userState = manager.getDomainVerificationUserState(appContext.packageName) ?: return false
                val state = userState.hostToStateMap.entries.firstOrNull { it.key.equals(host, ignoreCase = true) }?.value
                state == DomainVerificationUserState.DOMAIN_STATE_VERIFIED
            } catch (_: Exception) {
                false
            }
        }

        override fun signingCertSha256Fingerprints(): Set<String> {
            val pm = appContext.packageManager
            val signatures: Array<Signature> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    pm.getPackageInfo(
                        appContext.packageName,
                        PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()),
                    )
                } else {
                    @Suppress("DEPRECATION")
                    pm.getPackageInfo(appContext.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
                }
                val signingInfo = pkgInfo.signingInfo ?: return emptySet()
                val history = signingInfo.signingCertificateHistory
                val raw = if (signingInfo.hasMultipleSigners() || history.isNullOrEmpty()) {
                    signingInfo.apkContentsSigners
                } else {
                    history
                }
                raw ?: emptyArray()
            } else {
                @Suppress("DEPRECATION")
                val pkgInfo = pm.getPackageInfo(appContext.packageName, PackageManager.GET_SIGNATURES)
                @Suppress("DEPRECATION")
                pkgInfo.signatures ?: emptyArray()
            }
            return signatures.mapNotNull { sha256ColonHex(it.toByteArray()) }.toSet()
        }
    }

    internal class UrlConnectionHttpClient : HttpClient {
        override fun get(url: String, headers: Map<String, String>, timeoutMs: Int): HttpResult =
            execute("GET", url, headers, timeoutMs)

        override fun headOrGet(url: String, timeoutMs: Int): HttpResult {
            val headResult = execute("HEAD", url, emptyMap(), timeoutMs)
            if (headResult is HttpResult.Response && headResult.statusCode == 405) {
                return execute("GET", url, emptyMap(), timeoutMs)
            }
            return headResult
        }

        private fun execute(method: String, url: String, headers: Map<String, String>, timeoutMs: Int): HttpResult {
            var conn: HttpURLConnection? = null
            return try {
                conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = timeoutMs
                    readTimeout = timeoutMs
                    requestMethod = method
                    headers.forEach { (k, v) -> setRequestProperty(k, v) }
                }
                val code = conn.responseCode
                val contentType = conn.contentType
                val body = if (method == "HEAD") {
                    ""
                } else {
                    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                    stream?.use { input -> BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).readText() }.orEmpty()
                }
                HttpResult.Response(code, contentType, body)
            } catch (e: Exception) {
                HttpResult.Failure(e.message ?: e.javaClass.simpleName, e)
            } finally {
                conn?.disconnect()
            }
        }
    }

    companion object {
        const val PER_CHECK_TIMEOUT_MS = 5_000L
        const val TOTAL_TIMEOUT_MS = 10_000L
        const val DEFAULT_HOST = "dshl.in"
        const val BRIDGE_SDK_VERSION = "1.1.0"
        private const val KEY_PREFIX = "dlk_sdk_"

        const val PASS = "PASS"
        const val WARN = "WARN"
        const val FAIL = "FAIL"
        const val INFO = "INFO"

        const val ID_KEY_PRESENT = "key.present"
        const val ID_HOSTS_SET = "hosts.set"
        const val ID_MANIFEST_INTENT_FILTER = "manifest.intentFilter"
        const val ID_DOMAIN_VERIFIED = "domain.verified"
        const val ID_ASSOCIATION_FILE = "association.file"
        const val ID_SERVER_KEY = "server.key"
        const val ID_SERVER_FEATURES = "server.features"
        const val ID_NETWORK = "network"

        internal fun normalizeHost(raw: String): String =
            raw.trim().lowercase(Locale.US).removePrefix("https://").removePrefix("http://").substringBefore('/').substringBefore(':')

        internal fun normalizeFingerprint(raw: String): String = raw.trim().uppercase(Locale.US)

        internal fun sha256ColonHex(bytes: ByteArray): String? = try {
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString(":") { byte -> "%02X".format(Locale.US, byte) }
        } catch (_: Exception) {
            null
        }

        internal fun looksLikeJsonObject(body: String, contentType: String?): Boolean {
            val trimmed = body.trim()
            if (trimmed.isEmpty()) return false
            if (contentType != null && contentType.lowercase(Locale.US).contains("text/html")) return false
            if (!trimmed.startsWith("{")) return false
            return try {
                JSONObject(trimmed)
                true
            } catch (_: Exception) {
                false
            }
        }

        internal fun evaluateAssetLinks(body: String, packageName: String, appCertFingerprints: Set<String>): AssetLinksMatch {
            val array = try {
                JSONArray(body)
            } catch (_: Exception) {
                return AssetLinksMatch.INVALID_JSON
            }
            var packageFound = false
            for (i in 0 until array.length()) {
                val entry = array.optJSONObject(i) ?: continue
                val target = entry.optJSONObject("target") ?: continue
                val namespace = target.optString("namespace", "")
                if (namespace.isNotEmpty() && namespace != "android_app") continue
                if (target.optString("package_name", "") != packageName) continue
                packageFound = true
                val fps = target.optJSONArray("sha256_cert_fingerprints") ?: continue
                for (j in 0 until fps.length()) {
                    val fp = normalizeFingerprint(fps.optString(j, ""))
                    if (fp.isNotEmpty() && fp in appCertFingerprints) return AssetLinksMatch.MATCHED
                }
            }
            return if (packageFound) AssetLinksMatch.CERT_MISMATCH else AssetLinksMatch.PACKAGE_MISSING
        }
    }
}
