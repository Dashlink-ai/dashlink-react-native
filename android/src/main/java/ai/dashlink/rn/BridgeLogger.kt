package ai.dashlink.rn

import android.util.Log

/**
 * Phase 2 (G3) bridge logging. Off ("none") by default. Lines go to Logcat under
 * tag `Dashlink`. The app log handler lives in JavaScript (`Dashlink.setLogHandler`),
 * where it is delivered asynchronously and isolated from SDK calls (AC-G3-7).
 */
internal object BridgeLogger {
    const val TAG = "Dashlink"
    private const val KEY_PREFIX = "dlk_sdk_"

    @Volatile
    var level: String = "none"

    private fun rank(l: String): Int = when (l) {
        "error" -> 1
        "info" -> 2
        "debug" -> 3
        else -> 0
    }

    fun updateLevel(l: String?) {
        val lower = l?.trim()?.lowercase() ?: "debug"
        level = if (lower in setOf("none", "error", "info", "debug")) lower else "debug"
    }

    fun maskApiKey(apiKey: String?): String {
        val trimmed = apiKey?.trim().orEmpty()
        if (!trimmed.startsWith(KEY_PREFIX)) return "<redacted>"
        val suffix = trimmed.removePrefix(KEY_PREFIX)
        if (suffix.length <= 4) return "<redacted>"
        return "$KEY_PREFIX${suffix.substring(0, 4)}..."
    }

    private fun enabled(eventLevel: String): Boolean {
        val current = level
        return current != "none" && rank(eventLevel) <= rank(current)
    }

    fun info(message: String) = write("info", message)
    fun debug(message: String) = write("debug", message)
    fun error(message: String) = write("error", message)

    private fun write(eventLevel: String, message: String) {
        if (!enabled(eventLevel)) return
        try {
            when (eventLevel) {
                "error" -> Log.e(TAG, message)
                "info" -> Log.i(TAG, message)
                else -> Log.d(TAG, message)
            }
        } catch (_: Throwable) {
            // Never let platform logging crash the SDK.
        }
    }
}
