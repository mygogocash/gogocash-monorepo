package co.gogocash.gototrack

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat

class GototrackPromptReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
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
    // Accept taps open the activation screen directly through an activity
    // PendingIntent (#2379); this receiver only handles dismissals.
    const val ACTION_DISMISS = "co.gogocash.gototrack.action.PROMPT_DISMISS"
    const val EXTRA_NOTIFICATION_ID = "notificationId"
    const val EXTRA_MERCHANT_ID = "merchantId"
    const val EXTRA_FROM_SWIPE = "fromSwipe"
    private const val NOTIFICATION_ID_PROMPT = 7102
  }
}
