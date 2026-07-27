package co.gogocash.gototrack

/**
 * Pure gate for the "should we show another activation prompt?" decision.
 *
 * Extracted from GototrackMonitorService so the timestamp math lives in one
 * place, is testable without an Android runtime, and can be exercised with
 * an injectable clock.
 *
 * F2 — the cooldown key is `packageName:merchantId` (NOT
 * `packageName:detectionEventId`). The pre-fix code keyed on detection event
 * id, so every new match produced a fresh key and the 5-minute cooldown was
 * silently a no-op. Two matches for Shopee inside the cooldown window are
 * the *same* prompt — the merchant is the natural de-dupe unit.
 */
object GototrackPromptGate {

  data class State(
    val lastKey: String? = null,
    val lastPromptAtMs: Long = 0L,
  )

  data class Decision(
    val shouldPrompt: Boolean,
    val key: String,
    val nextState: State,
  )

  fun promptKey(packageName: String, merchantId: String): String {
    return "$packageName:$merchantId"
  }

  fun shouldPrompt(
    packageName: String,
    merchantId: String,
    nowMs: Long,
    state: State,
    cooldownMs: Long = DEFAULT_COOLDOWN_MS,
  ): Decision {
    val key = promptKey(packageName, merchantId)
    val withinCooldown =
      state.lastKey == key && nowMs - state.lastPromptAtMs < cooldownMs
    return if (withinCooldown) {
      Decision(shouldPrompt = false, key = key, nextState = state)
    } else {
      Decision(
        shouldPrompt = true,
        key = key,
        nextState = State(lastKey = key, lastPromptAtMs = nowMs),
      )
    }
  }

  const val DEFAULT_COOLDOWN_MS: Long = 5L * 60L * 1000L
}
