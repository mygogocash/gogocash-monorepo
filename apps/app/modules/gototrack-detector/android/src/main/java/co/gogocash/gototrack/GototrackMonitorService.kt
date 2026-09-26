package co.gogocash.gototrack

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors

/**
 * Foreground UsageStats monitor for GoGoTrack background activation prompts.
 * Polls foreground merchant apps, calls POST /gototrack/detect when enabled,
 * and surfaces an actionable notification (Accept / Dismiss).
 */
class GototrackMonitorService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
  private var lastPackage: String? = null
  private var lastDetectAtMs: Long = 0L
  // F2 — cooldown state now belongs to GototrackPromptGate so the pure
  // decision can be tested without a running Service. The service holds
  // only the state and asks the gate whether to fire.
  private var promptGateState: GototrackPromptGate.State = GototrackPromptGate.State()

  private val pollRunnable =
    object : Runnable {
      override fun run() {
        worker.execute {
          try {
            pollOnce()
          } catch (_: Exception) {
            // Keep the service alive; the next poll retries.
          }
        }
        handler.postDelayed(this, POLL_INTERVAL_MS)
      }
    }

  override fun onCreate() {
    super.onCreate()
    createNotificationChannel()
    startForeground(NOTIFICATION_ID_MONITOR, buildMonitorNotification())
    handler.post(pollRunnable)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        stopSelf()
        return START_NOT_STICKY
      }
    }
    return START_STICKY
  }

  override fun onDestroy() {
    handler.removeCallbacks(pollRunnable)
    worker.shutdownNow()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun pollOnce() {
    val prefs = GototrackPromptPreferences(this)
    if (!prefs.isBackgroundPromptsEnabled()) {
      stopSelf()
      return
    }

    // Usage Access revoked in Settings: nothing can be detected, so drop the
    // foreground service and its ongoing notification. The opt-in pref is
    // kept; the next JS config sync restarts the monitor once access returns.
    if (!GototrackUsageAccess.hasUsageAccess(this)) {
      stopSelf()
      return
    }

    val packageName = currentForegroundPackage() ?: return
    if (packageName == applicationContext.packageName) {
      return
    }

    // #973 — only enabled-merchant packages may leave the device. The JS runner
    // already filters; this native background path used to POST every foreground
    // package to /gototrack/detect, which made the store privacy contract
    // ("No broad installed-app inventory upload") untrue for background prompts
    // and burned the shared DETECT_RATE_LIMIT budget on unmatched app switches.
    // Empty allowlist fails closed — detecting nothing beats uploading a usage log.
    val merchantPackages = prefs.getMerchantPackages()
    if (merchantPackages.isEmpty()) {
      return
    }
    if (!merchantPackages.contains(packageName.lowercase(Locale.US))) {
      return
    }

    val now = System.currentTimeMillis()
    if (packageName == lastPackage) {
      if (now - lastDetectAtMs < SAME_PACKAGE_REDETECT_MS) {
        return
      }
    } else {
      lastPackage = packageName
    }
    lastDetectAtMs = now

    val apiBaseUrl = prefs.getApiBaseUrl() ?: return
    val authToken = prefs.getAuthToken() ?: return
    val detectResponse = callDetect(apiBaseUrl, authToken, packageName) ?: return
    if (!detectResponse.optBoolean("matched")) {
      return
    }
    if (detectResponse.optString("recommendedAction") != "activate") {
      return
    }

    val merchantId = detectResponse.optString("merchantId")
    val offerId = detectResponse.optInt("offerId", -1)
    val networkMerchantId = detectResponse.optInt("networkMerchantId", -1)
    if (merchantId.isNullOrBlank() || offerId < 0 || networkMerchantId < 0) {
      return
    }

    val detectionEventId = detectResponse.optString("detectionEventId", "")
    // F4 — respect per-merchant dismissals (24h TTL). A user who swiped
    // Shopee away is telling us "not now" for Shopee, not "keep pinging".
    if (prefs.isMerchantDismissed(merchantId, now)) {
      return
    }

    // F2 — delegate the cooldown decision to the pure gate. Same key shape
    // as the JS prompt coordinator: packageName:merchantId.
    val decision =
      GototrackPromptGate.shouldPrompt(
        packageName = packageName,
        merchantId = merchantId,
        nowMs = System.currentTimeMillis(),
        state = promptGateState,
        cooldownMs = PROMPT_COOLDOWN_MS,
      )
    if (!decision.shouldPrompt) {
      return
    }
    promptGateState = decision.nextState

    val merchantName = detectResponse.optString("merchantName", merchantId)
    showActivationNotification(
      packageName = packageName,
      merchantId = merchantId,
      merchantName = merchantName,
      offerId = offerId,
      networkMerchantId = networkMerchantId,
      detectionEventId = detectionEventId,
    )
  }

  private fun showActivationNotification(
    packageName: String,
    merchantId: String,
    merchantName: String,
    offerId: Int,
    networkMerchantId: Int,
    detectionEventId: String,
  ) {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val deepLink =
      buildActivateDeepLink(
        packageName,
        merchantId,
        merchantName,
        offerId,
        networkMerchantId,
        detectionEventId,
      )

    // Android 12+ / 16 (targetSdk 36) notification trampoline BAL fix (#2379):
    // Use an Activity Intent directly with PendingIntent.getActivity so tapping Accept
    // (or tapping the notification body) carries foreground launch privilege without a receiver hop.
    val acceptIntent =
      Intent(Intent.ACTION_VIEW, Uri.parse(deepLink)).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        setPackage(this@GototrackMonitorService.packageName)
      }
    val dismissIntent =
      Intent(this, GototrackPromptReceiver::class.java).apply {
        action = GototrackPromptReceiver.ACTION_DISMISS
        putExtra(GototrackPromptReceiver.EXTRA_NOTIFICATION_ID, NOTIFICATION_ID_PROMPT)
        putExtra(GototrackPromptReceiver.EXTRA_MERCHANT_ID, merchantId)
      }
    // F4 — swipe-to-dismiss must count. Without a delete intent the user's
    // swipe is silent to us and the same match could re-fire the next poll.
    val swipeIntent =
      Intent(this, GototrackPromptReceiver::class.java).apply {
        action = GototrackPromptReceiver.ACTION_DISMISS
        putExtra(GototrackPromptReceiver.EXTRA_NOTIFICATION_ID, NOTIFICATION_ID_PROMPT)
        putExtra(GototrackPromptReceiver.EXTRA_MERCHANT_ID, merchantId)
        putExtra(GototrackPromptReceiver.EXTRA_FROM_SWIPE, true)
      }

    // Single-use: one tap (body or Accept action) opens this detection's
    // activation screen once; the system cancels the PendingIntent after it.
    val acceptPending =
      PendingIntent.getActivity(
        this,
        1,
        acceptIntent,
        pendingIntentFlags(oneShot = true),
      )
    val dismissPending =
      PendingIntent.getBroadcast(
        this,
        2,
        dismissIntent,
        pendingIntentFlags(),
      )
    val swipePending =
      PendingIntent.getBroadcast(
        this,
        3,
        swipeIntent,
        pendingIntentFlags(),
      )

    val notification =
      NotificationCompat.Builder(this, PROMPT_CHANNEL_ID)
        .setSmallIcon(android.R.drawable.ic_dialog_info)
        .setContentTitle(getString(R.string.gototrack_prompt_title))
        .setContentText(
          getString(R.string.gototrack_prompt_body, merchantName),
        )
        .setOngoing(false)
        .setAutoCancel(true)
        .setContentIntent(acceptPending)
        // F2 — re-posting the same (id, tag) notification without
        // setOnlyAlertOnce re-buzzes the user. The cooldown is the calm
        // period; setOnlyAlertOnce keeps that calm period actually calm.
        .setOnlyAlertOnce(true)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
        // #2379 — body taps previously did nothing (no content intent), so a
        // user tapping the prompt text got zero feedback. Route body taps to
        // the same activation intent; setAutoCancel(true) dismisses on tap.
        .setContentIntent(acceptPending)
        .setDeleteIntent(swipePending)
        .addAction(
          android.R.drawable.ic_menu_close_clear_cancel,
          getString(R.string.gototrack_prompt_dismiss),
          dismissPending,
        )
        .addAction(
          android.R.drawable.ic_menu_send,
          getString(R.string.gototrack_prompt_accept),
          acceptPending,
        )
        .build()

    manager.notify(NOTIFICATION_ID_PROMPT, notification)
  }

  private fun buildMonitorNotification(): Notification {
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_dialog_info)
      .setContentTitle(getString(R.string.gototrack_monitor_title))
      .setContentText(getString(R.string.gototrack_monitor_body))
      .setOngoing(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .build()
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return
    }
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val monitorChannel =
      NotificationChannel(
        CHANNEL_ID,
        getString(R.string.gototrack_channel_name),
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        description = getString(R.string.gototrack_channel_description)
      }
    val promptChannel =
      NotificationChannel(
        PROMPT_CHANNEL_ID,
        getString(R.string.gototrack_prompt_channel_name),
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = getString(R.string.gototrack_prompt_channel_description)
        enableVibration(true)
      }
    manager.createNotificationChannel(monitorChannel)
    manager.createNotificationChannel(promptChannel)
  }

  private fun currentForegroundPackage(): String? {
    val usageStats =
      getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
    val end = System.currentTimeMillis()
    val begin = end - LOOKBACK_MS
    val events = usageStats.queryEvents(begin, end)
    val event = UsageEvents.Event()
    var latestPackage: String? = null
    // GoGoCash's own events count: when it is in front, pollOnce must see its
    // package and stand down. Skipping them returned the app used before it
    // (still inside the lookback), so the monitor prompted over GoGoCash and
    // spent the cooldown the next real merchant visit needed. The in-app
    // detector skips its own package on purpose; this path must not.
    while (events.hasNextEvent()) {
      events.getNextEvent(event)
      if (GototrackUsageAccess.isForegroundEvent(event.eventType)) {
        latestPackage = event.packageName
      }
    }
    return latestPackage
  }

  private fun callDetect(
    apiBaseUrl: String,
    authToken: String,
    packageName: String,
  ): JSONObject? {
    val url = URL("${apiBaseUrl.trimEnd('/')}/gototrack/detect")
    val connection = (url.openConnection() as HttpURLConnection).apply {
      requestMethod = "POST"
      setRequestProperty("Content-Type", "application/json")
      setRequestProperty("Authorization", "Bearer $authToken")
      doOutput = true
      connectTimeout = 15_000
      readTimeout = 15_000
    }

    // F16 — SimpleDateFormat UTC per call. The java.time.* ISO helpers
    // crash on Android API < 26 without core-library desugaring, which is
    // deliberately not pinned that low in our expo-build-properties. So
    // format the ISO-8601 string with SimpleDateFormat, which is universally
    // available. Constructed per call so it stays thread-safe without
    // explicit synchronization.
    val body =
      JSONObject()
        .put("method", "android_package")
        .put("packageName", packageName)
        .put("platform", "android")
        .put("observedAt", isoUtcNow())
        .toString()

    connection.outputStream.use { stream ->
      stream.write(body.toByteArray(Charsets.UTF_8))
    }

    val code = connection.responseCode
    val stream =
      if (code in 200..299) connection.inputStream else connection.errorStream
    val responseText =
      stream?.use { input ->
        BufferedReader(InputStreamReader(input)).readText()
      } ?: return null

    // L2 self-disarm — the server kill-switch surfaces as 503 with body
    // `{ code: "GOTOTRACK_DISABLED" }`. Clear the local flag and stopSelf
    // so a paused server does not leave us polling forever, and the JS
    // side sees the flip via the next syncBackgroundPromptConfig read.
    // F5 partial — 401/403 also stopSelf. Kotlin never refreshes the
    // token itself; JS re-syncs via the auth bridge when it recovers.
    if (code == 503 || code == 401 || code == 403) {
      val gotDisabled =
        code == 503 &&
          runCatching { JSONObject(responseText).optString("code") }.getOrNull() ==
            "GOTOTRACK_DISABLED"
      if (gotDisabled) {
        GototrackPromptPreferences(this)
          .setBackgroundPromptsEnabled(false)
      }
      if (code == 401 || code == 403) {
        GototrackPromptPreferences(this).setAuthToken(null)
      }
      stopSelf()
      return null
    }

    if (code !in 200..299) {
      return null
    }
    return JSONObject(responseText)
  }

  // FLAG_IMMUTABLE exists since API 23, below minSdk 24, so every supported
  // release gets immutable PendingIntents.
  private fun pendingIntentFlags(oneShot: Boolean = false): Int {
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    return if (oneShot) flags or PendingIntent.FLAG_ONE_SHOT else flags
  }

  companion object {
    const val ACTION_STOP = "co.gogocash.gototrack.action.STOP_MONITOR"
    private const val CHANNEL_ID = "gototrack_monitor"
    private const val PROMPT_CHANNEL_ID = "gototrack_prompt"
    private const val NOTIFICATION_ID_MONITOR = 7101
    // #2379 — internal (not private) so GototrackDetectorModule can cancel
    // the prompt when the /gototrack/activate route arrives: action taps on
    // an activity PendingIntent don't auto-cancel.
    internal const val NOTIFICATION_ID_PROMPT = 7102
    private const val LOOKBACK_MS = 120_000L
    private const val POLL_INTERVAL_MS = 3_000L
    // F2 — 60s minimum between detect POSTs for the same package. The
    // pre-fix 5s value hammered the API for a brand-app that stayed in
    // the foreground and duplicated notification stacks.
    private const val SAME_PACKAGE_REDETECT_MS = 60_000L
    private const val PROMPT_COOLDOWN_MS = 5L * 60L * 1000L

    fun buildActivateDeepLink(
      packageName: String,
      merchantId: String,
      merchantName: String,
      offerId: Int,
      networkMerchantId: Int,
      detectionEventId: String,
    ): String {
      val builder =
        Uri.Builder()
          .scheme("gogocash")
          .authority("gototrack")
          .appendPath("activate")
          .appendQueryParameter("merchantId", merchantId)
          .appendQueryParameter("merchantName", merchantName)
          .appendQueryParameter("offerId", offerId.toString())
          .appendQueryParameter("networkMerchantId", networkMerchantId.toString())
          .appendQueryParameter("packageName", packageName)
      if (detectionEventId.isNotBlank()) {
        builder.appendQueryParameter("detectionEventId", detectionEventId)
      }
      return builder.build().toString()
    }

    fun isoUtcNow(): String {
      val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
      format.timeZone = TimeZone.getTimeZone("UTC")
      return format.format(Date())
    }
  }
}
