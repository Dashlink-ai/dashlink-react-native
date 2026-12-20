package ai.dashlink.rn

import android.content.Context
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.facebook.react.bridge.WritableMap
import ai.dashlink.sdk.Dashlink
import java.lang.reflect.InvocationHandler
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Phase 2 (G4) in-app link creation bridge (`createLink`, `setApiBaseUrl`). Spec v3.1 section 6.
 *
 * The wrapper compiles against the published native dashlink-android 1.1.0, which does not
 * declare the G4 API. Every G4 member is therefore reached by reflection (same pattern as the
 * Flutter plugin's DashlinkCreateLinkBridge). When the loaded native SDK has no G4 API, or a
 * [LinkageError] is thrown, the call rejects with `native_version_too_old` (AC-X-1); nothing
 * throws NoSuchMethodError or NoClassDefFoundError.
 *
 * Native G4 shape (dashlink-android PR #6, 4b0e1df):
 * `Dashlink.createLink(options: CreateLinkOptions): DashlinkTask<CreatedLink>`,
 * `Dashlink.setApiBaseUrl(url: String)`, failures as DashlinkCreateLinkException with
 * `code`, `statusCode` and `retryAfterSeconds`.
 */
internal class DashlinkCreateLinkBridge(private val context: Context) {

    fun setApiBaseUrl(url: String?, promise: Promise) {
        if (!isAvailable()) {
            promise.rejectG4TooOld("setApiBaseUrl")
            return
        }
        try {
            Dashlink::class.java.getMethod("setApiBaseUrl", String::class.java).invoke(null, url)
            promise.resolve(null)
        } catch (e: InvocationTargetException) {
            val cause = e.targetException ?: e
            if (cause is LinkageError) promise.rejectG4TooOld("setApiBaseUrl")
            else promise.reject("invalid_argument", cause.message ?: "setApiBaseUrl failed")
        } catch (e: LinkageError) {
            promise.rejectG4TooOld("setApiBaseUrl")
        } catch (e: Exception) {
            promise.reject("invalid_argument", e.message ?: "setApiBaseUrl failed")
        }
    }

    fun createLink(options: ReadableMap?, promise: Promise) {
        if (!isAvailable()) {
            promise.rejectG4TooOld("createLink")
            return
        }
        val replied = AtomicBoolean(false)
        try {
            val nativeOptions = buildOptions(options)
            val sdk = Dashlink.getInstance(context)
            val task = sdk.javaClass.getMethod("createLink", optionsClass()).invoke(sdk, nativeOptions)
            if (task == null) {
                promise.reject("api_error", "createLink returned no task")
                return
            }
            val function1 = Class.forName("kotlin.jvm.functions.Function1")
            val onSuccess = proxy(function1) { args ->
                if (replied.compareAndSet(false, true)) {
                    val link = createdToMap(args?.getOrNull(0))
                    BridgeLogger.info("createLink finish: reused=${link.getBoolean("reused")}")
                    promise.resolve(link)
                }
                Unit
            }
            val onFailure = proxy(function1) { args ->
                if (replied.compareAndSet(false, true)) {
                    rejectFailure(promise, args?.getOrNull(0) as? Throwable)
                }
                Unit
            }
            task.javaClass.getMethod("addOnSuccessListener", function1).invoke(task, onSuccess)
            task.javaClass.getMethod("addOnFailureListener", function1).invoke(task, onFailure)
        } catch (e: InvocationTargetException) {
            val cause = e.targetException ?: e
            if (replied.compareAndSet(false, true)) {
                if (cause is LinkageError) promise.rejectG4TooOld("createLink") else rejectFailure(promise, cause)
            }
        } catch (e: LinkageError) {
            if (replied.compareAndSet(false, true)) promise.rejectG4TooOld("createLink")
        } catch (e: Exception) {
            if (replied.compareAndSet(false, true)) rejectFailure(promise, e)
        }
    }

    /**
     * Builds native CreateLinkOptions positionally in the spec / Android PR #6 constructor order:
     * destinationUrl, templateId, deepLinkValue, params, utmSource, utmMedium, utmCampaign,
     * utmTerm, utmContent, backHalf, title, dedupeKey, expiresInSeconds.
     */
    private fun buildOptions(map: ReadableMap?): Any {
        val cls = optionsClass()
        val params = LinkedHashMap<String, String>()
        map?.getMapOrNull("params")?.let { p ->
            val it = p.keySetIterator()
            while (it.hasNextKey()) {
                val k = it.nextKey()
                if (p.getType(k) == ReadableType.String) p.getString(k)?.let { v -> params[k] = v }
            }
        }
        val utm = map?.getMapOrNull("utm")
        fun u(key: String): String? = utm?.stringOrNull(key)?.ifEmpty { null }
        val expires: Long? = map?.let {
            if (it.hasKey("expiresInSeconds") && it.getType("expiresInSeconds") == ReadableType.Number) {
                it.getDouble("expiresInSeconds").toLong()
            } else null
        }
        val values = listOf<Any?>(
            map?.stringOrNull("destinationUrl") ?: "",
            map?.stringOrNull("templateId"),
            map?.stringOrNull("deepLinkValue"),
            params,
            u("source"), u("medium"), u("campaign"), u("term"), u("content"),
            map?.stringOrNull("backHalf"),
            map?.stringOrNull("title"),
            map?.stringOrNull("dedupeKey"),
            expires,
        )
        val ctor = cls.declaredConstructors
            .filter { c -> c.parameterTypes.none { it.name == "kotlin.jvm.internal.DefaultConstructorMarker" } }
            .maxByOrNull { it.parameterTypes.size }
            ?: throw NoSuchMethodException("CreateLinkOptions constructor")
        ctor.isAccessible = true
        val types = ctor.parameterTypes
        val args = arrayOfNulls<Any>(types.size)
        for (i in types.indices) {
            if (i < values.size) args[i] = values[i] else if (types[i] == Integer.TYPE) args[i] = 0
        }
        return ctor.newInstance(*args)
    }

    private fun createdToMap(link: Any?): WritableMap = Arguments.createMap().apply {
        putString("url", link?.let { readProperty(it, "getUrl") }?.toString() ?: "")
        putString("backHalf", link?.let { readProperty(it, "getBackHalf") } as? String ?: "")
        putString("domain", link?.let { readProperty(it, "getDomain") } as? String ?: "")
        putBoolean("reused", (link?.let { readProperty(it, "getReused") } as? Boolean) ?: false)
    }

    /** Maps a native failure to the spec v3.1 section 6 error codes, with details in userInfo. */
    private fun rejectFailure(promise: Promise, error: Throwable?) {
        if (error is LinkageError) {
            promise.rejectG4TooOld("createLink")
            return
        }
        val serverCode = (error?.let { readProperty(it, "getCode") } as? String)
            ?: (error?.let { readProperty(it, "getErrorCode") } as? String)
        val status = error?.let {
            (readProperty(it, "getStatusCode") as? Number)?.toInt()
                ?: (readProperty(it, "getHttpStatus") as? Number)?.toInt()
        }
        val retryAfter = error?.let { (readProperty(it, "getRetryAfterSeconds") as? Number)?.toLong() }
        val code = mapCode(serverCode, status, error)
        val info = Arguments.createMap()
        if (serverCode != null) info.putString("serverCode", serverCode)
        if (status != null) info.putInt("statusCode", status)
        if (retryAfter != null && code == "rate_limited") info.putDouble("retryAfterSeconds", retryAfter.toDouble())
        var message = error?.message ?: "createLink failed"
        if (code == "rate_limited" && (message.isBlank() || looksLikeHtml(message))) {
            // Option A: any HTTP 429 (incl. a proxy HTML page) gets a clean message.
            message = RATE_LIMIT_FALLBACK_MESSAGE
        } else if (looksLikeHtml(message)) {
            message = "createLink failed" + (status?.let { " (HTTP $it)" } ?: "")
        }
        BridgeLogger.error("createLink finish: error=$code" + (status?.let { " status=$it" } ?: ""))
        promise.reject(code, message, info)
    }

    private fun mapCode(serverCode: String?, status: Int?, error: Throwable?): String {
        if (status == 429) return "rate_limited"
        when (serverCode) {
            "unauthorized", "scope_missing", "sdk_create_disabled", "key_owner_invalid",
            "quota_exceeded", "invalid_destination", "domain_not_allowed", "allow_list_empty",
            "template_not_found", "back_half_taken", "network", "native_version_too_old",
            -> return serverCode
            "not_configured" -> return "unauthorized"
            "rate_limited", "daily_cap_exceeded" -> return "rate_limited"
        }
        if (serverCode != null) return "api_error"
        when (status) {
            401 -> return "unauthorized"
            402 -> return "quota_exceeded"
        }
        val name = error?.javaClass?.simpleName ?: ""
        if (error is java.io.IOException || name.contains("Network", ignoreCase = true)) return "network"
        return "api_error"
    }

    private fun proxy(iface: Class<*>, block: (Array<Any?>?) -> Any?): Any =
        Proxy.newProxyInstance(iface.classLoader, arrayOf(iface), InvocationHandler { self, method, args ->
            when (method.name) {
                "invoke" -> try {
                    block(args)
                } catch (_: Throwable) {
                    Unit
                }
                "toString" -> "DashlinkRnProxy"
                "hashCode" -> System.identityHashCode(self)
                "equals" -> self === args?.getOrNull(0)
                else -> null
            }
        })

    companion object {
        const val RATE_LIMIT_FALLBACK_MESSAGE = "Rate limit exceeded. Try again later."

        private fun optionsClass(): Class<*> = Class.forName("ai.dashlink.sdk.CreateLinkOptions")

        fun isAvailable(): Boolean = try {
            val options = optionsClass()
            Class.forName("ai.dashlink.sdk.CreatedLink")
            Dashlink::class.java.getMethod("createLink", options)
            Dashlink::class.java.getMethod("setApiBaseUrl", String::class.java)
            true
        } catch (_: Throwable) {
            false
        }

        fun looksLikeHtml(message: String): Boolean =
            Regex("<\\s*(!doctype|html|head|body|title|h1|div|p)\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)

        fun readProperty(target: Any, getter: String): Any? = try {
            target.javaClass.getMethod(getter).invoke(target)
        } catch (_: Throwable) {
            null
        }
    }
}

private fun Promise.rejectG4TooOld(method: String) {
    reject(
        "native_version_too_old",
        "Dashlink.$method() requires a native Dashlink Android SDK with the G4 createLink API (1.2.0 or newer)",
    )
}

private fun ReadableMap.getMapOrNull(key: String): ReadableMap? =
    if (hasKey(key) && getType(key) == ReadableType.Map) getMap(key) else null

private fun ReadableMap.stringOrNull(key: String): String? =
    if (hasKey(key) && getType(key) == ReadableType.String) getString(key) else null
