/**
 * Client-side whitelist for partner deeplinks (#1060 Phase 10).
 *
 * The quest-task catalog delivers an opaque `deeplink_key` (see
 * `PartnerAppConfig.deeplink_key` in `packages/contracts/src/partner-program.ts`)
 * that the customer app resolves LOCALLY to a URL. The API never returns
 * the URL itself — a compromised registry row must never be able to make
 * the customer app open an arbitrary destination.
 *
 * If a `deeplink_key` is missing, unknown, or resolves to nothing, the caller
 * MUST refuse to navigate; there is no "guess" fallback. That fail-closed
 * posture is the whole point of an opaque key.
 *
 * Return links here follow the delivery mandate: prefer `gogocash://` for
 * native handoff and `app.gogocash.co` for web. Never use `gogocash.app` —
 * that domain is not ours and any URL there would fail-open into a phishing
 * risk that this whitelist exists to prevent.
 */

// Every quest task the click handler cares about is scoped by
// `partner_key`, so the map is keyed on that slug. `deeplink_key` on
// `PartnerAppConfig` currently mirrors the same value in the seed
// (`partner-registry.service.ts:281,318,349` all default it to the
// partner_key), so the caller can pass either — see resolvePartnerDeeplink.
const PARTNER_DEEPLINK_URLS: Readonly<
  Record<string, readonly [string, ...string[]]>
> = Object.freeze({
  // MiniPay (Opera dApp browser). Web is the only supported surface today —
  // `apps/app/src/auth/minipaySiwe.ts` bails out on native — so the primary
  // URL is our own web-hosted partner landing. `gogocash://minipay` is
  // reserved for a future native passthrough and kept whitelisted so a
  // universal-link handoff doesn't need a follow-up code change.
  minipay: Object.freeze([
    "https://app.gogocash.co/partner/minipay",
    "gogocash://minipay",
  ]) as readonly [string, ...string[]],
});

/**
 * Case-insensitive so admin typos ("MiniPay") still resolve. Trailing/leading
 * whitespace is stripped for the same reason. Returns null on ANY problem:
 * empty input, unknown key, empty allowlist entry.
 *
 * The returned URL is always the FIRST entry in the allowlist — the canonical
 * one. Callers that need to accept alternates (e.g. a native return URL) use
 * `isPartnerDeeplinkAllowed` to validate an incoming URL against the same list.
 */
export function resolvePartnerDeeplinkUrl(
  deeplinkKey: string | null | undefined,
): string | null {
  const key = normalizeKey(deeplinkKey);
  if (!key) return null;
  const entry = PARTNER_DEEPLINK_URLS[key];
  if (!entry || entry.length === 0) return null;
  return entry[0];
}

/**
 * Does `url` exactly match one of the whitelisted entries for `deeplinkKey`?
 * Used by return-URL validators (SIWE, click-to-launch handoff) that must
 * refuse to redirect anywhere the client did not pre-approve.
 *
 * Exact string match, deliberately. A prefix check would let a compromised
 * registry inject `?next=<attacker>` onto our own domain and pass; the
 * caller-visible destination has to be a byte-for-byte match with the
 * whitelist.
 */
export function isPartnerDeeplinkAllowed(
  deeplinkKey: string | null | undefined,
  url: string | null | undefined,
): boolean {
  const key = normalizeKey(deeplinkKey);
  if (!key) return false;
  const candidate = typeof url === "string" ? url.trim() : "";
  if (!candidate) return false;
  const entry = PARTNER_DEEPLINK_URLS[key];
  if (!entry) return false;
  return entry.includes(candidate);
}

/**
 * Enumerate registered partner deeplink keys. Exposed for observability
 * (log which partners the client understands) and test coverage — never
 * used to gate navigation, since a registered key with no live catalog
 * task should still not open anything.
 */
export function listRegisteredPartnerDeeplinkKeys(): readonly string[] {
  return Object.freeze(Object.keys(PARTNER_DEEPLINK_URLS));
}

function normalizeKey(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase();
}
