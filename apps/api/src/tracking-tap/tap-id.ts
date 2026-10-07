import { Types } from 'mongoose';

/**
 * #3109 / #3127 B1 — secured per-tap ID in its own Involve link slot.
 *
 * `aff_sub2` is the GoGoTrack / manual activation receipt (bare 24-hex). Putting
 * a tap's ObjectId there would make every Shop Now order look like an
 * activation receipt and hold as `activation_receipt_unresolved` when none
 * exists. The tap ID therefore rides `aff_sub3` with a `t_` prefix that can
 * never match the 24-hex receipt shape.
 *
 * Read only as a tracing id — never as a payment or activation receipt.
 */
export const TAP_ID_AFF_SUB_PARAM = 'aff_sub3';
export const TAP_ID_PREFIX = 't_';

const OBJECT_ID_HEX_24 = /^[0-9a-fA-F]{24}$/;
const TAP_ID_TOKEN = /^t_([0-9a-fA-F]{24})$/;

/** `t_<24-hex>` — never a bare ObjectId hex string. */
export function formatTapIdForLink(tapId: Types.ObjectId | string): string {
  const hex =
    typeof tapId === 'string'
      ? tapId.trim().toLowerCase()
      : tapId.toHexString();
  if (!OBJECT_ID_HEX_24.test(hex)) {
    throw new Error('tap id must be a 24-character hexadecimal ObjectId');
  }
  return `${TAP_ID_PREFIX}${hex}`;
}

/** Parse `aff_sub3` / echo value → 24-hex tap id, or null when not our token. */
export function parseTapIdFromAffSub3(
  value: unknown,
): Types.ObjectId | undefined {
  if (typeof value !== 'string') return undefined;
  const match = TAP_ID_TOKEN.exec(value.trim());
  if (!match) return undefined;
  return new Types.ObjectId(match[1].toLowerCase());
}

/**
 * Stamp (or replace) `aff_sub3=t_<id>` on a tracking URL. Leaves `aff_sub` /
 * `aff_sub2` alone. Invalid URLs are returned unchanged so a mint answer is
 * never lost over a decorate failure.
 */
export function stampTapIdOnTrackingUrl(
  trackingUrl: string,
  tapId: Types.ObjectId | string,
): string {
  try {
    const url = new URL(trackingUrl);
    url.searchParams.set(TAP_ID_AFF_SUB_PARAM, formatTapIdForLink(tapId));
    return url.toString();
  } catch {
    return trackingUrl;
  }
}

/**
 * Stamp a tap id onto a mint/click-out answer. Supports a bare deeplink string
 * or an object that carries `deeplink` (Involve cache row, xtra/manual result,
 * affiliate mint outcome). Other shapes are returned unchanged.
 */
export function stampTapIdInResult<T>(value: T, tapId: Types.ObjectId): T {
  if (typeof value === 'string') {
    return stampTapIdOnTrackingUrl(value, tapId) as T;
  }
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'deeplink' in value &&
    typeof (value as { deeplink?: unknown }).deeplink === 'string'
  ) {
    const row = value as { deeplink: string };
    return {
      ...row,
      deeplink: stampTapIdOnTrackingUrl(row.deeplink, tapId),
    } as T;
  }
  return value;
}
