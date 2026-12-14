package ai.dashlink.rn

import android.content.Intent
import android.net.Uri
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import ai.dashlink.sdk.Dashlink
import ai.dashlink.sdk.PendingDynamicLink

class DashlinkModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

    private var hosts: List<String> = emptyList()

    override fun getName(): String = "Dashlink"

    @ReactMethod
    fun setDynamicLinkHosts(hosts: ReadableArray, promise: Promise) {
        this.hosts = (0 until hosts.size()).mapNotNull { hosts.getString(it) }
        applyHosts()
        promise.resolve(null)
    }

    @ReactMethod
    fun configure(apiKey: String, promise: Promise) {
        try {
            Dashlink.configure(ctx, apiKey)
            applyHosts()
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("configure", e.message)
        }
    }

    @ReactMethod
    fun getDynamicLink(promise: Promise) {
        val activity = ctx.currentActivity
        if (activity == null) {
            promise.reject("no_activity", "Dashlink requires an Activity")
            return
        }
        applyHosts(activity)
        Dashlink.getInstance(activity).getDynamicLink(activity.intent)
            .addOnSuccessListener { pending -> promise.resolve(pending.toMap()) }
            .addOnFailureListener { e -> promise.reject("resolve", e.message) }
    }

    @ReactMethod
    fun handleUniversalLink(url: String, promise: Promise) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        applyHosts()
        Dashlink.getInstance(ctx).getDynamicLink(intent)
            .addOnSuccessListener { pending -> promise.resolve(pending.toMap()) }
            .addOnFailureListener { e -> promise.reject("resolve", e.message) }
    }

    private fun applyHosts(context: android.content.Context = ctx) {
        try {
            Dashlink.getInstance(context).setDynamicLinkHosts(hosts)
        } catch (_: Exception) {
            // configure has not run yet; the next resolve applies the stored list.
        }
    }
}

private fun PendingDynamicLink?.toMap() = this?.let {
    Arguments.createMap().apply {
        putString("appUrl", it.appUrl)
        putString("destinationUrl", it.destinationUrl)
        putString("fallbackUrl", it.fallbackUrl)
        putString("clickId", it.clickId)
        putBoolean("isDeferred", it.isDeferred)
        putString("matchType", it.matchType)
        putString("outcome", it.outcome)
        putString("utmSource", it.utmSource)
        putString("utmMedium", it.utmMedium)
        putString("utmCampaign", it.utmCampaign)
        putString("shortUrl", it.shortUrl)
    }
}
