import { expect } from "vitest";

/**
 * #1847 — scan an analytics payload for a literal that must never leak, without
 * losing to the random-id lottery.
 *
 * Several guards assert that a specific id never reaches analytics by
 * serializing the whole payload and checking it does not contain that literal:
 *
 *     expect(JSON.stringify(opened?.[1])).not.toContain("9988");
 *
 * The payload also carries ids minted from `Math.random()` and `Date.now()` in
 * `analytics/bus`. Those are base36, so a short digit run like `9988` or `3180`
 * turns up inside one by chance — rarely, but often enough that it has already
 * reddened CI on an unrelated branch and cost a push retry. A guard that fails
 * without its defect present teaches people to re-run instead of trust it.
 *
 * Excluding the generated ids costs no coverage: they are derived from a clock
 * and a PRNG, so they cannot carry a shop id, an account number, or anything
 * else these guards look for.
 */
const GENERATED_ID_FIELDS = [
  "session_id",
  "analytics_session_id",
  "journey_id",
] as const;

/**
 * `s_msttjwd6_tk0isyzgdxb`, `j_msttjwdu_fc3cezufnuf` — the shape every id the
 * bus mints shares. Used to catch a NEW random field arriving later, which
 * would quietly reopen the lottery this helper exists to close.
 */
const GENERATED_ID_PATTERN = /^[a-z]_[a-z0-9]{6,}_[a-z0-9]{6,}$/;

/**
 * Serialize an analytics payload with its generated ids removed.
 *
 * Fails loudly rather than silently narrowing:
 *   - if none of the known id fields is present, the field names have drifted
 *     and the redaction is a no-op that would still look like a passing guard;
 *   - if a remaining value still looks like a generated id, a new random field
 *     has appeared and belongs in `GENERATED_ID_FIELDS`.
 */
export function scannableAnalyticsPayload(payload: unknown): string {
  expect(payload, "analytics payload was not captured").toBeTruthy();
  const source = payload as Record<string, unknown>;

  const present = GENERATED_ID_FIELDS.filter((field) => field in source);
  expect(
    present.length,
    `none of ${GENERATED_ID_FIELDS.join(", ")} is on this payload — the bus's ` +
      `field names have changed, so this redaction now removes nothing and the ` +
      `random-id lottery is back. Update GENERATED_ID_FIELDS.`,
  ).toBeGreaterThan(0);

  const scannable: Record<string, unknown> = { ...source };
  for (const field of GENERATED_ID_FIELDS) delete scannable[field];

  for (const [key, value] of Object.entries(scannable)) {
    if (typeof value !== "string") continue;
    expect(
      GENERATED_ID_PATTERN.test(value),
      `${key} looks like a generated id — add it to GENERATED_ID_FIELDS or this ` +
        `guard will fail at random.`,
    ).toBe(false);
  }

  return JSON.stringify(scannable);
}
