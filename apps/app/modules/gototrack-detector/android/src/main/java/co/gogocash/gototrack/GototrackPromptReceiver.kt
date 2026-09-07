package co.gogocash.gototrack

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationManagerCompat

class GototrackPromptReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      ACTION_ACCEPT -> {
        val deepLink = intent.getStringExtra(EXTRA_DEEPLINK) ?: return
        val launchIntent =
          Intent(Intent.ACTION_VIEW, Uri.parse(deepLink)).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            setPackage(context.packageName)
          }
        try {
          context.startActivity(launchIntent)
        } catch (_: Throwable) {
          // Ignored if BAL-blocked on Android 12+; GototrackMonitorService now uses
          // direct PendingIntent.getActivity for prompts (#2379).
        }
        NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID_PROMPT)
      }
      ACTION_DISMISS -> {
        val notificationId =
          intent.getIntExtra(EXTRA_NOTIFICATION_ID, NOTIFICATION_ID_PROMPT)
        NotificationManagerCompat.from(context).cancel(notificationId)
        // F4 — both explicit "Dismiss" tap and swipe (setDeleteIntent)
        // route through this branch and must mute the merchant for the
        // 24h TTL. Without this, swipe was silent and the same match
        // re-fired the next poll cycle.
        val merchantId = intent.getStringExtra(EXTRA_MERCHANT_ID)
        if (!merchantId.isNullOrBlank()) {
          markMerchantDismissed(context, merchantId)
        }
      }
    }
  }

  private fun markMerchantDismissed(context: Context, merchantId: String) {
    GototrackPromptPreferences(context).markMerchantDismissed(merchantId)
  }

  companion object {
    const val ACTION_ACCEPT = "co.gogocash.gototrack.action.PROMPT_ACCEPT"
    const val ACTION_DISMISS = "co.gogocash.gototrack.action.PROMPT_DISMISS"
    const val EXTRA_DEEPLINK = "deeplink"
    const val EXTRA_NOTIFICATION_ID = "notificationId"
    const val EXTRA_MERCHANT_ID = "merchantId"
    const val EXTRA_FROM_SWIPE = "fromSwipe"
    private const val NOTIFICATION_ID_PROMPT = 7102
  }
}
