import { Types } from 'mongoose';

/**
 * #3109 (flow B1) — the per-tap ID in its own link slot.
 *
 * The tap record's `_id` rides on the member's link as `aff_sub3=t_<24 hex>`.
 * The `t_` prefix means the value is never a bare 24-hex ObjectId, so intake
 * can never mistake it for a GoGoTrack or manual activation receipt: those
 * stay in `aff_sub2`, and only `aff_sub2` is read as a receipt. The member tag
 * (`aff_sub` / `aff_sub1`) is untouched. The tap ID is a tracing ID only: it
 * links an order to the tap that produced it and never holds, credits or
 * attributes an order.
 *
 * The stamp goes on AFTER the partner mint, so a reused (cached) link gets a
 * fresh tap ID without another `/deeplink/generate` call, which would count
 * against Involve's 1,000-unique-links-per-30-days cap. GoGoTrack's
 * `aff_sub2` receipt is set on the minted link the same way.
 *
 * Rollout: off until `TRACKING_TAP_ID_SLOT_ENABLED=1`, and only on partners
 * whose links carry Involve's `aff_sub*` parameters. Turning it on waits for a
 * real test order per partner that proves the partner sends `aff_sub3` back.
 */
export const TAP_ID_PARAM = 'aff_sub3';
const TAP_ID_PREFIX = 't_';
export const TRACKING_TAP_ID_SLOT_ENABLED_ENV = 'TRACKING_TAP_ID_SLOT_ENABLED';

/**
 * Partners whose tracking links use Involve's `aff_sub*` parameters: Involve
 * itself, and manual offers (the manual click tags the stored link with
 * `aff_sub` and `aff_sub2`). Optimise, AccessTrade and Impact name their sub
 * IDs differently, so their links are never stamped.
 */
const TAP_ID_SLOT_PARTNERS: readonly string[] = ['involve', 'manual'];

const TAP_ID_PATTERN = /^t_([0-9a-f]{24})$/i;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/;

/** Only the literal `1` turns the slot on (same idiom as BACKUP_PARTNER_ENABLED). */
export function isTapIdSlotEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[TRACKING_TAP_ID_SLOT_ENABLED_ENV] === '1';
}

/** Whether a link minted for `partner` gets the tap ID right now. */
export function tapIdSlotApplies(
  partner: unknown,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    isTapIdSlotEnabled(env) &&
    typeof partner === 'string' &&
    TAP_ID_SLOT_PARTNERS.includes(partner.trim().toLowerCase())
  );
}

/** `t_<24 hex>` for a tap row id. Throws on anything that is not an ObjectId. */
export function formatTapId(tapId: Types.ObjectId | string): string {
  const hex =
    typeof tapId === 'string'
      ? tapId.trim().toLowerCase()
      : tapId.toHexString();
  if (!OBJECT_ID_HEX.test(hex)) {
    throw new Error('tap id must be a 24-hex ObjectId');
  }
  return `${TAP_ID_PREFIX}${hex}`;
}

/**
 * The tap row id (24 lowercase hex) from a slot value, or `undefined`. Only the
 * `t_` form is accepted: a bare ObjectId, an activation receipt or any other
 * shape is not a tap ID.
 */
export function parseTapId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const match = TAP_ID_PATTERN.exec(raw.trim());
  return match ? match[1].toLowerCase() : undefined;
}

/**
 * The link with `aff_sub3=t_<id>`. Appends the parameter and leaves every
 * other byte of the link as it was (the member tag and receipt included); an
 * existing `aff_sub3` is replaced so the link carries exactly one. A value
 * that is not an absolute URL is returned unchanged: nothing is stamped onto
 * a link that cannot be parsed.
 */
export function withTapSubId(
  deeplink: string,
  tapId: Types.ObjectId | string,
): string {
  if (typeof deeplink !== 'string' || !deeplink) return deeplink;
  const value = formatTapId(tapId);
  let url: URL;
  try {
    url = new URL(deeplink);
  } catch {
    return deeplink;
  }
  if (url.searchParams.has(TAP_ID_PARAM)) {
    url.searchParams.set(TAP_ID_PARAM, value);
    return url.toString();
  }
  const hashAt = deeplink.indexOf('#');
  const base = hashAt === -1 ? deeplink : deeplink.slice(0, hashAt);
  const fragment = hashAt === -1 ? '' : deeplink.slice(hashAt);
  const separator = !base.includes('?')
    ? '?'
    : base.endsWith('?') || base.endsWith('&')
      ? ''
      : '&';
  return `${base}${separator}${TAP_ID_PARAM}=${value}${fragment}`;
}
