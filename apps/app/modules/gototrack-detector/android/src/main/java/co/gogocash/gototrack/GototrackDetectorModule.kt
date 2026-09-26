package co.gogocash.gototrack

import android.Manifest
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * GoGoTrack Android foreground-app detector (UsageStats) plus optional background
 * monitor service for system activation prompts.
 */
class GototrackDetectorModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("GototrackDetector")

    Events("onMerchantMatch")

    Function("isAndroidSupported") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
    }

    AsyncFunction("hasUsageAccessPermission") {
      GototrackUsageAccess.hasUsageAccess(requireContext())
    }

    AsyncFunction("openUsageAccessSettings") {
      val intent = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startSettingsActivity(requireContext(), intent)
    }

    // F3 — the prompt channel is useless without POST_NOTIFICATIONS on
    // API 33+. Expose the runtime check through NotificationManagerCompat
    // (which also honors per-channel blocking on older APIs). Stay on the
    // native path — pulling a whole notifications-focused Expo module in
    // just for a permission bool would bloat the dev-client for no reason.
    AsyncFunction("hasNotificationPermission") {
      NotificationManagerCompat.from(requireContext())
        .areNotificationsEnabled()
    }

    AsyncFunction("requestNotificationPermission") {
      // On < 33 there is no runtime permission — the channel just needs
      // to be enabled. We return the current areNotificationsEnabled()
      // rather than false, so the JS layer's happy path matches reality.
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
        return@AsyncFunction NotificationManagerCompat.from(requireContext())
          .areNotificationsEnabled()
      }

      val context = requireContext()
      val alreadyGranted =
        ContextCompat.checkSelfPermission(
          context,
          Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
      if (alreadyGranted) {
        return@AsyncFunction true
      }

      // The runtime rationale flow lives in the JS layer; from Kotlin we
      // route the user to the app-notification settings page. Requesting
      // the runtime permission from a module (without an Activity result
      // pipe) is fragile — the settings deeplink is the honest UX.
      val settingsIntent =
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
          putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      startSettingsActivity(context, settingsIntent)
      false
    }

    AsyncFunction("openNotificationSettings") {
      val context = requireContext()
      val intent =
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
          putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      startSettingsActivity(context, intent)
    }

    AsyncFunction("getCurrentForegroundPackage") {
      currentForegroundPackage()
    }

    AsyncFunction("startDetection") {
      startMonitorService()
    }

    AsyncFunction("stopDetection") {
      stopMonitorService()
    }

    // #2379 — Accept/body taps now open the activation screen directly via an
    // activity PendingIntent, which — unlike the old broadcast trampoline —
    // does not auto-cancel the prompt. The /gototrack/activate route calls
    // this on arrival so a served prompt never lingers. No-op off-Android by
    // construction (the module is absent there).
    AsyncFunction("dismissPromptNotification") {
      NotificationManagerCompat.from(requireContext())
        .cancel(GototrackMonitorService.NOTIFICATION_ID_PROMPT)
    }

    AsyncFunction("syncBackgroundPromptConfig") { config: Map<String, Any?> ->
      val prefs = GototrackPromptPreferences(requireContext())
      val enabled = config["enabled"] as? Boolean ?: false
      prefs.setBackgroundPromptsEnabled(enabled)
      prefs.setAuthToken(config["authToken"] as? String)
      prefs.setApiBaseUrl(config["apiBaseUrl"] as? String)

      // #973 — persist the enabled-merchant package allowlist when JS supplies
      // it. Omit the key to leave the prior allowlist alone (toggle-only syncs);
      // pass an empty list to clear (logout / fail-closed).
      if (config.containsKey("merchantPackages")) {
        val rawPackages = config["merchantPackages"]
        val packages =
          when (rawPackages) {
            is List<*> -> rawPackages.filterIsInstance<String>()
            is Array<*> -> rawPackages.filterIsInstance<String>()
            else -> emptyList()
          }
        prefs.setMerchantPackages(packages)
      }

      // F3 — a foreground service with no way to notify is a shrieking
      // permanent monitor notification and no prompts. Self-disarm here
      // instead of shipping that experience.
      val canPrompt =
        NotificationManagerCompat.from(requireContext())
          .areNotificationsEnabled()

      if (enabled && canPrompt) {
        startMonitorService()
      } else {
        if (enabled && !canPrompt) {
          prefs.setBackgroundPromptsEnabled(false)
        }
        stopMonitorService()
      }
    }
  }

  private fun requireContext(): Context =
    appContext.reactContext ?: throw ReactContextUnavailableException()

  // Some OEM builds ship without the usage-access screen, and API 24-25 have no
  // per-app notification settings screen. Fall back to the app's details page
  // (where both can still be reached); if even that is missing, do nothing
  // rather than rejecting the JS call.
  private fun startSettingsActivity(context: Context, intent: Intent) {
    try {
      context.startActivity(intent)
    } catch (_: ActivityNotFoundException) {
      val fallback =
        Intent(
          Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          Uri.fromParts("package", context.packageName, null),
        ).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      try {
        context.startActivity(fallback)
      } catch (_: ActivityNotFoundException) {
        // No settings activity at all on this device.
      }
    }
  }

  private fun startMonitorService() {
    val context = requireContext()
    val prefs = GototrackPromptPreferences(context)
    if (!prefs.isBackgroundPromptsEnabled()) {
      return
    }
    val intent = Intent(context, GototrackMonitorService::class.java)
    ContextCompat.startForegroundService(context, intent)
  }

  private fun stopMonitorService() {
    val context = requireContext()
    val stopIntent =
      Intent(context, GototrackMonitorService::class.java).apply {
        action = GototrackMonitorService.ACTION_STOP
      }
    context.startService(stopIntent)
  }

  private fun currentForegroundPackage(): String? {
    if (!GototrackUsageAccess.hasUsageAccess(requireContext())) return null
    val context = requireContext()
    val usageStats =
      context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
    val end = System.currentTimeMillis()
    val begin = end - LOOKBACK_MS
    val events = usageStats.queryEvents(begin, end)
    val event = UsageEvents.Event()
    var latestPackage: String? = null
    while (events.hasNextEvent()) {
      events.getNextEvent(event)
      if (GototrackUsageAccess.isForegroundEvent(event.eventType) &&
        event.packageName != context.packageName
      ) {
        latestPackage = event.packageName
      }
    }
    return latestPackage
  }

  companion object {
    private const val LOOKBACK_MS = 120_000L
  }
}

private class ReactContextUnavailableException :
  CodedException("GototrackDetector: React context is unavailable")
