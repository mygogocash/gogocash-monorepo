package co.gogocash.securewindow

import android.app.Activity
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.KeyboardShortcutGroup
import android.view.Menu
import android.view.MotionEvent
import android.view.View
import android.view.Window
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

private const val TAG = "SecureWindow"

/** Shortest gap between two onObscuredTouch events. */
internal const val OBSCURED_TOUCH_NOTICE_INTERVAL_MS = 3_000L

/**
 * Window protections for screens that move money or take one-time codes.
 *
 * enable():
 *  - decorView.filterTouchesWhenObscured drops touches while another app's
 *    window covers this one.
 *  - The window's callback is wrapped so a dropped touch sends the
 *    onObscuredTouch event (at most once per OBSCURED_TOUCH_NOTICE_INTERVAL_MS).
 *    On Android 7-11 a screen-filter app marks every touch obscured, and the
 *    screen would otherwise ignore every tap without saying why.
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

  // Touched only on the main thread: enable(), disable() and OnDestroy's post.
  private var obscuredTouchCallback: ObscuredTouchCallback? = null

  override fun definition() = ModuleDefinition {
    Name("SecureWindow")

    Events("onObscuredTouch")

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
    installObscuredTouchNotice(window)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      decorView.setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_YES)
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      window.setHideOverlayWindows(true)
    }
  }

  private fun installObscuredTouchNotice(window: Window) {
    val original = window.callback ?: return
    val wrapper = ObscuredTouchCallback(original) { notifyObscuredTouch() }
    obscuredTouchCallback = wrapper
    window.callback = wrapper
  }

  private fun notifyObscuredTouch() {
    try {
      sendEvent("onObscuredTouch")
    } catch (error: Exception) {
      // The notice is best effort. A runtime that is being torn down must not
      // turn a touch the framework was going to drop anyway into a crash.
      Log.w(TAG, "Could not report an obscured touch", error)
    }
  }

  private fun disable() {
    val activity = securedActivity?.get()
    securedActivity = null
    val wrapper = obscuredTouchCallback
    obscuredTouchCallback = null
    // Silence the wrapper first: if another library has wrapped the callback
    // since, ours stays in its chain and must pass touches through quietly.
    wrapper?.detach()
    val window = activity?.window ?: return
    val decorView = window.decorView

    // Only unlink the wrapper while the window still holds it directly.
    // Replacing a later wrapper would drop that library from the chain.
    if (wrapper != null && window.callback === wrapper) {
      window.callback = wrapper.original
    }

    decorView.filterTouchesWhenObscured = false

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      decorView.setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_AUTO)
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      window.setHideOverlayWindows(false)
    }
  }
}

/**
 * Forwards every Window.Callback method to the callback it replaced (normally
 * the Activity). Interface delegation covers the abstract methods; the Java
 * default methods are forwarded explicitly so they reach the Activity too.
 *
 * dispatchTouchEvent only observes: it reports a touch-down the framework is
 * about to drop and then hands the event on unchanged, so
 * filterTouchesWhenObscured still decides. View.onFilterTouchEventForSecurity
 * drops exactly FLAG_WINDOW_IS_OBSCURED. A partially obscured touch (another
 * window overlaps this one, but not where the finger is) is delivered, so it
 * does not count.
 */
class ObscuredTouchCallback(
  val original: Window.Callback,
  onObscuredTouch: () -> Unit,
) : Window.Callback by original {
  @Volatile
  private var onObscuredTouch: (() -> Unit)? = onObscuredTouch

  private var hasNotified = false
  private var lastNoticeAt = 0L

  /** Stop reporting. Releases the module so a stale wrapper holds nothing. */
  fun detach() {
    onObscuredTouch = null
  }

  override fun dispatchTouchEvent(event: MotionEvent?): Boolean {
    if (event != null &&
      event.actionMasked == MotionEvent.ACTION_DOWN &&
      event.flags and MotionEvent.FLAG_WINDOW_IS_OBSCURED != 0
    ) {
      reportThrottled()
    }
    return original.dispatchTouchEvent(event)
  }

  private fun reportThrottled() {
    val report = onObscuredTouch ?: return
    val now = SystemClock.uptimeMillis()
    if (hasNotified && now - lastNoticeAt < OBSCURED_TOUCH_NOTICE_INTERVAL_MS) return
    hasNotified = true
    lastNoticeAt = now
    report()
  }

  override fun onProvideKeyboardShortcuts(
    data: MutableList<KeyboardShortcutGroup>?,
    menu: Menu?,
    deviceId: Int,
  ) {
    original.onProvideKeyboardShortcuts(data, menu, deviceId)
  }

  override fun onPointerCaptureChanged(hasCapture: Boolean) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      original.onPointerCaptureChanged(hasCapture)
    }
  }
}
