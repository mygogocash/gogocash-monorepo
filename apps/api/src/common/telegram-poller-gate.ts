/**
 * Gate for the Telegram getUpdates long-poller (TelegramBotModule).
 *
 * TELEGRAM_BOT_TOKEN serves two purposes with different placement needs:
 * Mini App initData HMAC verification (auth.service) must run on every
 * HTTP-serving instance, but Telegram allows exactly ONE getUpdates poller
 * per token — a second poller produces 409 Conflict and split updates. This
 * gate lets the web service keep the token for verification while only the
 * worker service runs the poller.
 *
 * Only the literal string 'false' in TELEGRAM_POLLER_ENABLED disables (same
 * exact-match idiom as CRON_ENABLED), so environments without the variable
 * keep the pre-split behavior: poller runs wherever a real token is set.
 * Token semantics: trimmed, set, and not the PLACEHOLDER sentinel — the same
 * normalization auth.service applies, so the poller and Mini App verification
 * can never disagree about whether a token is real.
 *
 * Takes the whole env object (not per-key defaults) so callers that pass a
 * captured env — describeSchedulerOwnership audits an injected env — never
 * fall back to ambient process.env for keys the object omits.
 */
export function isTelegramPollerEnabled(
  env: {
    TELEGRAM_BOT_TOKEN?: string;
    TELEGRAM_POLLER_ENABLED?: string;
  } = process.env,
): boolean {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const hasRealToken = Boolean(token && token !== 'PLACEHOLDER');
  return hasRealToken && env.TELEGRAM_POLLER_ENABLED !== 'false';
}
