package co.gogocash.gototrack

import android.content.Context
import org.json.JSONException
import org.json.JSONObject

/**
 * Wrapper over SharedPreferences for the GoGoTrack native monitor.
 *
 * F4 — merchant-level dismissals are stored as a JSON map keyed by
 * `merchantId` with a `dismissUntil` epoch-ms value. A user swiping the
 * Shopee prompt away should mute Shopee for 24 hours, then let us prompt
 * again — a plain bool would either mute forever (wrong) or forget on the
 * very next poll (also wrong). The JSON map + TTL gives us per-merchant
 * expiry with one flat SharedPreferences key.
 */
class GototrackPromptPreferences(context: Context) {
  private val prefs =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun isBackgroundPromptsEnabled(): Boolean {
    return prefs.getBoolean(KEY_ENABLED, false)
  }

  fun setBackgroundPromptsEnabled(enabled: Boolean) {
    prefs.edit().putBoolean(KEY_ENABLED, enabled).apply()
  }

  fun getAuthToken(): String? {
    return prefs.getString(KEY_AUTH_TOKEN, null)?.takeIf { it.isNotBlank() }
  }

  fun setAuthToken(token: String?) {
    prefs.edit().putString(KEY_AUTH_TOKEN, token).apply()
  }

  fun getApiBaseUrl(): String? {
    return prefs.getString(KEY_API_BASE_URL, null)?.takeIf { it.isNotBlank() }
  }

  fun setApiBaseUrl(url: String?) {
    prefs.edit().putString(KEY_API_BASE_URL, url).apply()
  }

  /**
   * isDismissed — returns true if the merchant is currently muted
   * (dismissUntil in the future). Expired entries are treated as
   * absent — no auto-cleanup, the next dismissal on the same merchant
   * overwrites.
   */
  fun isMerchantDismissed(merchantId: String, nowMs: Long = System.currentTimeMillis()): Boolean {
    if (merchantId.isBlank()) return false
    val map = readDismissMap()
    val dismissUntil = map.optLong(merchantId, 0L)
    return dismissUntil > nowMs
  }

  fun markMerchantDismissed(
    merchantId: String,
    nowMs: Long = System.currentTimeMillis(),
    ttlMs: Long = DISMISS_TTL_MS,
  ) {
    if (merchantId.isBlank()) return
    val map = readDismissMap()
    map.put(merchantId, nowMs + ttlMs)
    prefs.edit().putString(KEY_DISMISS_MAP, map.toString()).apply()
  }

  fun clearMerchantDismissal(merchantId: String) {
    if (merchantId.isBlank()) return
    val map = readDismissMap()
    map.remove(merchantId)
    prefs.edit().putString(KEY_DISMISS_MAP, map.toString()).apply()
  }

  private fun readDismissMap(): JSONObject {
    val raw = prefs.getString(KEY_DISMISS_MAP, null) ?: return JSONObject()
    return try {
      JSONObject(raw)
    } catch (_: JSONException) {
      JSONObject()
    }
  }

  companion object {
    const val PREFS_NAME = "gogocash_gototrack_prompts"
    const val KEY_ENABLED = "background_prompts_enabled"
    const val KEY_AUTH_TOKEN = "auth_token"
    const val KEY_API_BASE_URL = "api_base_url"
    const val KEY_DISMISS_MAP = "dismiss_until_json"
    // F4 — 24h TTL. Long enough that a "not now" doesn't nag the user on
    // the same shopping session, short enough that tomorrow's shop still
    // gets the cashback nudge.
    const val DISMISS_TTL_MS: Long = 24L * 60L * 60L * 1000L
  }
}
