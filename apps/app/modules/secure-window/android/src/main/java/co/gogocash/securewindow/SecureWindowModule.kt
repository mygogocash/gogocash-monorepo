package co.gogocash.securewindow

import android.app.Activity
import android.os.Build
import android.view.View
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

/**
 * Window protections for screens that move money or take one-time codes.
 *
 * enable():
 *  - decorView.filterTouchesWhenObscured drops touches while another app's
 *    window covers this one.
 *  - API 34+: only accessibility services flagged isAccessibilityTool (screen
 *    readers, switch access) can read or act on the window's views.
 *  - API 31+: Window.setHideOverlayWindows(true) hides non-system overlay
 *    windows while this window is shown. It needs HIDE_OVERLAY_WINDOWS, a normal
 *    install-time permission declared in this module's manifest.
 *
 * disable() returns the window that enable() changed to the platform defaults,
 * even if the foreground Activity has since changed. Nothing else in the app
 * sets these on the decorView, so defaults are restored rather than values read
 * back from the view: a read-back can see a leftover from an instance that was
 * torn down mid-screen, and on API 34+ filterTouchesWhenObscured already makes
 * isAccessibilityDataSensitive read true. Both run on the main thread and
 * resolve without doing anything when no Activity is available. JS
 * reference-counts focused screens (secureWindowFocus.ts), so enable/disable
 * arrive paired.
 *
 * OnDestroy (for example a JS reload) reverts the protections too, because the
 * JS focus cleanup never runs when the runtime is torn down.
 */
class SecureWindowModule : Module() {
  @Volatile
  private var securedActivity: WeakReference<Activity>? = null

  override fun definition() = ModuleDefinition {
    Name("SecureWindow")

    AsyncFunction("enable") {
      enable()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("disable") {
      disable()
    }.runOnQueue(Queues.MAIN)

    OnDestroy {
      // Teardown cancels the module's main queue, so post to the UI thread.
      securedActivity?.get()?.runOnUiThread { disable() }
    }
  }

  private fun enable() {
    val activity = appContext.currentActivity ?: return
    if (securedActivity?.get() === activity) {
      return
    }
    // A different (e.g. recreated) Activity was protected: restore it first.
    disable()
    val window = activity.window ?: return
    val decorView = window.decorView

    // Recorded before any change so disable() can undo a partial enable().
    securedActivity = WeakReference(activity)
    decorView.filterTouchesWhenObscured = true

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      decorView.setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_YES)
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      window.setHideOverlayWindows(true)
    }
  }

  private fun disable() {
    val activity = securedActivity?.get()
    securedActivity = null
    val window = activity?.window ?: return
    val decorView = window.decorView

    decorView.filterTouchesWhenObscured = false

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      decorView.setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_AUTO)
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      window.setHideOverlayWindows(false)
    }
  }
}
