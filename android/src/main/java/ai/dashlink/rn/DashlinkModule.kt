package ai.dashlink.rn

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import ai.dashlink.sdk.Dashlink
import ai.dashlink.sdk.PendingDynamicLink
import java.lang.reflect.Method
import java.util.concurrent.atomic.AtomicBoolean

class DashlinkModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

    private var hosts: List<String> = emptyList()

    /** Last key passed to configure() through this bridge (kept as given, for key.present). */
    @Volatile
    private var lastConfiguredKey: String? = null

    private companion object {
        const val ACTIVITY_WAIT_MS = 10_000L
        val validateExecutor = java.util.concurrent.Executors.newSingleThreadExecutor { r ->
            Thread(r, "dashlink-rn-validate-bridge").apply { isDaemon = true }
        }
    }

    override fun getName(): String = "Dashlink"

    @ReactMethod
    fun setDynamicLinkHosts(hosts: ReadableArray, promise: Promise) {
        this.hosts = (0 until hosts.size()).mapNotNull { hosts.getString(it) }
        BridgeLogger.info("hosts set: count=${this.hosts.size} hosts=${this.hosts.joinToString(",")}")
        applyHosts()
        promise.resolve(null)
    }

    @ReactMethod
    fun configure(apiKey: String, promise: Promise) {
        try {
            Dashlink.configure(ctx, apiKey)
            lastConfiguredKey = apiKey
            BridgeLogger.info("configure: key=${BridgeLogger.maskApiKey(apiKey)}")
            applyHosts()
            promise.resolve(null)
        } catch (e: Exception) {
            BridgeLogger.error("configure: failed key=${BridgeLogger.maskApiKey(apiKey)}")
            promise.reject("configure", e.message)
        }
    }

    @ReactMethod
    fun getDynamicLink(promise: Promise) {
        val activity = ctx.currentActivity
        if (activity != null) {
            resolveFromActivity(activity, promise)
        } else {
            awaitActivity(promise)
        }
    }

    private fun resolveFromActivity(activity: Activity, promise: Promise) {
        applyHosts(activity)
        BridgeLogger.debug("getDynamicLink start")
        Dashlink.getInstance(activity).getDynamicLink(activity.intent)
            .addOnSuccessListener { pending ->
                logResolved("getDynamicLink", pending)
                promise.resolve(pending.toMap())
            }
            .addOnFailureListener { e ->
                BridgeLogger.error("getDynamicLink finish: error=${e.message}")
                promise.reject("resolve", e.message)
            }
    }

    // On RN 0.73 the JS startup effect can run before the host Activity is attached.
    // Wait for the first resume with an Activity, then resolve from its launch intent.
    private fun awaitActivity(promise: Promise) {
        val handler = Handler(Looper.getMainLooper())
        val done = AtomicBoolean(false)
        lateinit var listener: LifecycleEventListener
        val timeout = Runnable {
            if (done.compareAndSet(false, true)) {
                ctx.removeLifecycleEventListener(listener)
                promise.reject("no_activity", "Dashlink requires an Activity")
            }
        }
        listener = object : LifecycleEventListener {
            override fun onHostResume() {
                val activity = ctx.currentActivity ?: return
                if (!done.compareAndSet(false, true)) return
                handler.removeCallbacks(timeout)
                ctx.removeLifecycleEventListener(this)
                resolveFromActivity(activity, promise)
            }

            override fun onHostPause() {}

            override fun onHostDestroy() {}
        }
        handler.postDelayed(timeout, ACTIVITY_WAIT_MS)
        ctx.addLifecycleEventListener(listener)
    }

    @ReactMethod
    fun handleUniversalLink(url: String, promise: Promise) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        applyHosts()
        BridgeLogger.debug("handleUniversalLink start")
        Dashlink.getInstance(ctx).getDynamicLink(intent)
            .addOnSuccessListener { pending ->
                logResolved("handleUniversalLink", pending)
                promise.resolve(pending.toMap())
            }
            .addOnFailureListener { e ->
                BridgeLogger.error("handleUniversalLink finish: error=${e.message}")
                promise.reject("resolve", e.message)
            }
    }

    // Phase 2 (G4) in-app link creation. Delegates to the native Android G4 API by reflection
    // (DashlinkCreateLinkBridge); rejects with native_version_too_old when the native SDK
    // lacks G4 (1.1.0 or older) or throws LinkageError (AC-X-1).

    @ReactMethod
    fun createLink(options: ReadableMap?, promise: Promise) {
        DashlinkCreateLinkBridge(ctx.applicationContext).createLink(options, promise)
    }

    @ReactMethod
    fun setApiBaseUrl(url: String?, promise: Promise) {
        DashlinkCreateLinkBridge(ctx.applicationContext).setApiBaseUrl(url, promise)
    }

    // Phase 1 (G2) stored links and the probabilistic-matching opt-out. Each new
    // method first checks that the native SDK on the classpath has the 1.1.0 API
    // and otherwise rejects with native_version_too_old (never NoSuchMethodError).
    // The capability check is used instead of Dashlink.SDK_VERSION because the
    // native version constant is only bumped at release time.

    @ReactMethod
    fun getFirstLink(promise: Promise) = storedLinkCall(promise, "getFirstLink")

    @ReactMethod
    fun getLatestLink(promise: Promise) = storedLinkCall(promise, "getLatestLink")

    @ReactMethod
    fun clearStoredLinks(promise: Promise) {
        if (!NativePhase1.supported) {
            promise.rejectNativeTooOld("clearStoredLinks")
            return
        }
        try {
            val sdk = configuredInstance()
            if (sdk != null) NativePhase1.instanceMethod("clearStoredLinks")?.invoke(sdk)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("clear", e.cause?.message ?: e.message)
        }
    }

    @ReactMethod
    fun setProbabilisticMatchingEnabled(enabled: Boolean, promise: Promise) {
        if (!NativePhase1.supported) {
            promise.rejectNativeTooOld("setProbabilisticMatchingEnabled")
            return
        }
        try {
            // Context overload persists immediately even before configure().
            val setter = Dashlink::class.java.methods.firstOrNull {
                it.name == "setProbabilisticMatchingEnabled" &&
                    it.parameterTypes.size == 2 &&
                    it.parameterTypes[0] == Context::class.java
            }
            if (setter != null) {
                setter.invoke(Dashlink, ctx.applicationContext, enabled)
            } else {
                Dashlink::class.java.getMethod("setProbabilisticMatchingEnabled", Boolean::class.javaPrimitiveType)
                    .invoke(Dashlink, enabled)
            }
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("probabilistic_matching", e.cause?.message ?: e.message)
        }
    }

    @ReactMethod
    fun isProbabilisticMatchingEnabled(promise: Promise) {
        if (!NativePhase1.supported) {
            promise.rejectNativeTooOld("isProbabilisticMatchingEnabled")
            return
        }
        try {
            val sdk = configuredInstance()
            val value = if (sdk != null) {
                NativePhase1.instanceMethod("isProbabilisticMatchingEnabled")?.invoke(sdk) as? Boolean
            } else {
                // Before configure() there is no native instance to ask; native Android default is on.
                true
            }
            promise.resolve(value ?: true)
        } catch (e: Exception) {
            promise.reject("probabilistic_matching", e.cause?.message ?: e.message)
        }
    }

    // Phase 2 (G3) diagnostics. Implemented in the bridge so it builds and runs
    // against the published native Dashlink Android 1.1.0 (G3 native APIs are not
    // released yet). Never publishes analytics.

    @ReactMethod
    fun enableLogging(level: String?, promise: Promise) {
        if (!nativeSupportsDiagnostics()) {
            promise.rejectNativeTooOld("enableLogging")
            return
        }
        BridgeLogger.updateLevel(level)
        promise.resolve(null)
    }

    @ReactMethod
    fun validateIntegration(promise: Promise) {
        if (!nativeSupportsDiagnostics()) {
            promise.rejectNativeTooOld("validateIntegration")
            return
        }
        validateExecutor.execute {
            try {
                val key = configuredApiKey()
                val hostsSnapshot = hosts
                BridgeLogger.info("validateIntegration: start hosts=${hostsSnapshot.size}")
                val report = IntegrationValidator(IntegrationValidator.AndroidEnvironment(ctx))
                    .validate(key, hostsSnapshot)
                BridgeLogger.info(
                    "validateIntegration: finish passed=${report.passed} " +
                        report.checks.joinToString(" ") { "${it.id}=${it.status}" },
                )
                val checks = Arguments.createArray()
                report.checks.forEach { c ->
                    checks.pushMap(
                        Arguments.createMap().apply {
                            putString("id", c.id)
                            putString("status", c.status)
                            putString("message", c.message)
                            if (c.fix == null) putNull("fix") else putString("fix", c.fix)
                        },
                    )
                }
                promise.resolve(
                    Arguments.createMap().apply {
                        putBoolean("passed", report.passed)
                        putArray("checks", checks)
                    },
                )
            } catch (e: LinkageError) {
                // Native SDK classes/methods missing at runtime (AC-X-1): same code as Phase 1.
                BridgeLogger.error("validateIntegration: native SDK linkage error")
                promise.rejectNativeTooOld("validateIntegration")
            } catch (e: Exception) {
                BridgeLogger.error("validateIntegration: failed")
                promise.reject("validate", e.message)
            }
        }
    }

    /**
     * AC-X-1: G3 diagnostics need a native SDK with the Phase 1 (1.1.0) API. A native SDK
     * older than 1.1.0 (or one that cannot be inspected) is rejected with native_version_too_old.
     */
    private fun nativeSupportsDiagnostics(): Boolean = try {
        NativePhase1.supported
    } catch (_: Throwable) {
        false
    }

    /**
     * Raw configured key: the key passed to configure() in this process, else the
     * key the native SDK persisted (SharedPreferences "ai.dashlink.sdk" / "api_key").
     * Read raw so a stale wrong-prefix value is reported by key.present.
     */
    private fun configuredApiKey(): String? {
        lastConfiguredKey?.let { if (it.isNotBlank()) return it }
        return try {
            ctx.applicationContext
                .getSharedPreferences("ai.dashlink.sdk", Context.MODE_PRIVATE)
                .getString("api_key", null)
        } catch (_: Exception) {
            null
        }
    }

    private fun logResolved(method: String, pending: PendingDynamicLink?) {
        if (pending == null) {
            BridgeLogger.info("$method finish: outcome=none match_type=none click_id=none")
            return
        }
        BridgeLogger.info(
            "$method finish: outcome=${pending.outcome} match_type=${pending.matchType} click_id=${pending.clickId}",
        )
    }

    private fun storedLinkCall(promise: Promise, method: String) {
        if (!NativePhase1.supported) {
            promise.rejectNativeTooOld(method)
            return
        }
        try {
            val sdk = configuredInstance()
            val link = if (sdk == null) null else NativePhase1.instanceMethod(method)?.invoke(sdk) as? PendingDynamicLink
            promise.resolve(link.toMap())
        } catch (e: Exception) {
            promise.reject("stored_link", e.cause?.message ?: e.message)
        }
    }

    /** The configured native instance, or null when configure() has not run and no key is stored. */
    private fun configuredInstance(): Dashlink? = try {
        Dashlink.getInstance(ctx)
    } catch (_: Exception) {
        null
    }

    private fun applyHosts(context: android.content.Context = ctx) {
        try {
            Dashlink.getInstance(context).setDynamicLinkHosts(hosts)
        } catch (_: Exception) {
            // configure has not run yet; the next resolve applies the stored list.
        }
    }
}

private fun Promise.rejectNativeTooOld(method: String) {
    reject(
        "native_version_too_old",
        "Dashlink.$method() requires the native Dashlink Android SDK 1.1.0 or newer"
    )
}

/** Reflective access to the native 1.1.0 API so the bridge also loads against native 1.0.x. */
internal object NativePhase1 {
    val supported: Boolean by lazy {
        instanceMethod("getFirstLink") != null && instanceMethod("getLatestLink") != null
    }

    fun instanceMethod(name: String): Method? = try {
        Dashlink::class.java.getMethod(name)
    } catch (_: Throwable) {
        null
    }

    fun getter(name: String): Method? = try {
        PendingDynamicLink::class.java.getMethod(name)
    } catch (_: Throwable) {
        null
    }
}

private fun PendingDynamicLink.readString(getter: String): String? =
    NativePhase1.getter(getter)?.invoke(this) as? String

private fun PendingDynamicLink?.toMap(): WritableMap? = this?.let { link ->
    Arguments.createMap().apply {
        putString("appUrl", link.appUrl)
        putString("destinationUrl", link.destinationUrl)
        putString("fallbackUrl", link.fallbackUrl)
        putString("clickId", link.clickId)
        putBoolean("isDeferred", link.isDeferred)
        putString("matchType", link.matchType)
        putString("outcome", link.outcome)
        putString("utmSource", link.utmSource)
        putString("utmMedium", link.utmMedium)
        putString("utmCampaign", link.utmCampaign)
        putString("shortUrl", link.shortUrl)
        putPhase1Fields(link)
    }
}

private fun WritableMap.putPhase1Fields(link: PendingDynamicLink) {
    if (!NativePhase1.supported) {
        // Native 1.0.x payload: defaults per spec (params = {}, isFirstOpen = false, others null).
        putNull("utmTerm")
        putNull("utmContent")
        putNull("utmId")
        putBoolean("isFirstOpen", false)
        putNull("deepLinkValue")
        putMap("params", Arguments.createMap())
        putNull("matchConfidence")
        return
    }
    putStringOrNull("utmTerm", link.readString("getUtmTerm"))
    putStringOrNull("utmContent", link.readString("getUtmContent"))
    putStringOrNull("utmId", link.readString("getUtmId"))
    putBoolean("isFirstOpen", (NativePhase1.getter("isFirstOpen")?.invoke(link) as? Boolean) ?: false)
    putStringOrNull("deepLinkValue", link.readString("getDeepLinkValue"))
    val params = Arguments.createMap()
    @Suppress("UNCHECKED_CAST")
    val stored = NativePhase1.getter("getParams")?.invoke(link) as? Map<String, String>
    stored?.forEach { (k, v) -> params.putString(k, v) }
    putMap("params", params)
    val confidence = NativePhase1.getter("getMatchConfidence")?.invoke(link) as? Number
    if (confidence == null) putNull("matchConfidence") else putDouble("matchConfidence", confidence.toDouble())
}

private fun WritableMap.putStringOrNull(key: String, value: String?) {
    if (value == null) putNull(key) else putString(key, value)
}
