package ai.dashlink.rn

import android.content.Intent
import android.net.Uri
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import ai.dashlink.sdk.Dashlink
import ai.dashlink.sdk.PendingDynamicLink

class DashlinkModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

    override fun getName(): String = "Dashlink"

    @ReactMethod
    fun getDynamicLink(promise: Promise) {
        val activity = currentActivity
        if (activity == null) {
            promise.reject("no_activity", "Dashlink requires an Activity")
            return
        }
        Dashlink.getInstance(activity).getDynamicLink(activity.intent)
            .addOnSuccessListener { pending -> promise.resolve(pending.toMap()) }
            .addOnFailureListener { e -> promise.reject("resolve", e.message) }
    }

    @ReactMethod
    fun handleUniversalLink(url: String, promise: Promise) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        Dashlink.getInstance(ctx).getDynamicLink(intent)
            .addOnSuccessListener { pending -> promise.resolve(pending.toMap()) }
            .addOnFailureListener { e -> promise.reject("resolve", e.message) }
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
