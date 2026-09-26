package co.gogocash.folding

import androidx.core.util.Consumer
import androidx.window.java.layout.WindowInfoTrackerCallbackAdapter
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowLayoutInfo
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executor

/**
 * Emits FoldingFeature snapshots for dual-pane hinge gutters.
 * Fail-soft: if WindowInfoTracker / activity is unavailable, getFoldingFeature
 * returns null and no events are emitted.
 */
class FoldingFeatureModule : Module() {
  private var latestSnapshot: Map<String, Any?>? = null
  private var layoutConsumer: Consumer<WindowLayoutInfo>? = null
  // The adapter maps each consumer to its collector job per instance, so the
  // instance that registered a consumer must be the one that removes it.
  private var layoutTracker: WindowInfoTrackerCallbackAdapter? = null
  private var trackedActivity: android.app.Activity? = null

  override fun definition() = ModuleDefinition {
    Name("FoldingFeature")

    Events("foldingFeatureChanged")

    OnStartObserving {
      startObserving()
    }

    OnStopObserving {
      stopObserving()
    }

    OnDestroy {
      stopObserving()
    }

    AsyncFunction("getFoldingFeature") {
      // Best-effort attach if a caller polls before any listener is registered.
      if (layoutConsumer == null) {
        startObserving()
      }
      latestSnapshot
    }
  }

  private fun startObserving() {
    val activity = appContext.currentActivity ?: return
    if (trackedActivity === activity && layoutConsumer != null) {
      return
    }
    stopObserving()
    trackedActivity = activity

    try {
      val tracker =
        WindowInfoTrackerCallbackAdapter(WindowInfoTracker.getOrCreate(activity))
      val executor = Executor { command -> command.run() }
      val consumer = Consumer<WindowLayoutInfo> { info ->
        val snapshot = mapLayoutInfo(info)
        latestSnapshot = snapshot
        sendEvent(
          "foldingFeatureChanged",
          snapshot ?: mapOf("state" to null),
        )
      }
      layoutConsumer = consumer
      layoutTracker = tracker
      tracker.addWindowLayoutInfoListener(activity, executor, consumer)
    } catch (_: Throwable) {
      latestSnapshot = null
      layoutConsumer = null
      layoutTracker = null
      trackedActivity = null
    }
  }

  private fun stopObserving() {
    val tracker = layoutTracker
    val consumer = layoutConsumer
    if (tracker != null && consumer != null) {
      try {
        tracker.removeWindowLayoutInfoListener(consumer)
      } catch (_: Throwable) {
        // ignore teardown races
      }
    }
    layoutConsumer = null
    layoutTracker = null
    trackedActivity = null
  }

  private fun mapLayoutInfo(info: WindowLayoutInfo): Map<String, Any?>? {
    val feature = info.displayFeatures
      .filterIsInstance<FoldingFeature>()
      .firstOrNull()
      ?: return null

    val state = when (feature.state) {
      FoldingFeature.State.FLAT -> "FLAT"
      FoldingFeature.State.HALF_OPENED -> "HALF_OPENED"
      else -> "FLAT"
    }
    val orientation = when (feature.orientation) {
      FoldingFeature.Orientation.VERTICAL -> "VERTICAL"
      FoldingFeature.Orientation.HORIZONTAL -> "HORIZONTAL"
      else -> "VERTICAL"
    }
    val bounds = feature.bounds

    return mapOf(
      "state" to state,
      "orientation" to orientation,
      "isSeparating" to feature.isSeparating,
      "bounds" to mapOf(
        "x" to bounds.left,
        "y" to bounds.top,
        "width" to bounds.width(),
        "height" to bounds.height(),
      ),
    )
  }
}
