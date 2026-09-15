/**
 * What kind of thing opened an invite link, in the only detail we keep.
 *
 * The bucket IS the privacy control, not a convenience. A raw `User-Agent` is a
 * fingerprint — version, build, model, engine — and one stored beside a visit
 * would survive as a way to recognise a stranger long after the visit row that
 * named them was deleted. That would quietly undo the ninety-day promise the
 * rest of this system makes. So the agent is read once, reduced to one word
 * from a fixed list, and never written down.
 *
 * The list answers exactly the founder's question — "iPhone, Samsung, etc." —
 * and nothing finer. `unknown` (no agent at all) is kept apart from `other` (an
 * agent we could not place) because they mean different things when the funnel
 * looks wrong: the first says the request arrived bare, the second says a real
 * browser exists that this list does not know about yet.
 */

export const REFERRAL_VISIT_DEVICES = [
  'iphone',
  'ipad',
  'samsung',
  'android',
  'mac',
  'windows',
  'other',
  'unknown',
] as const;

export type ReferralVisitDevice = (typeof REFERRAL_VISIT_DEVICES)[number];

/**
 * Agents arrive on an unauthenticated endpoint, so the string is attacker-
 * controlled and unbounded. Only this much is ever scanned; a megabyte of
 * padding costs the same as a real agent and buys the sender nothing.
 */
const MAX_AGENT_SCAN = 512;

/**
 * Samsung handsets are the founder's named example, and half of them never say
 * "Samsung": only their own browser sets `SamsungBrowser`, while the same phone
 * running Chrome identifies itself solely by its `SM-` model code. Matching the
 * model code as well is what stops most Galaxy traffic being filed as generic
 * Android.
 */
const SAMSUNG_MODEL = /\bsm-[a-z0-9]{4,}/;

export function referralVisitDevice(
  userAgent?: string | null,
): ReferralVisitDevice {
  const agent = typeof userAgent === 'string' ? userAgent.trim() : '';
  if (!agent) return 'unknown';

  const probe = agent.slice(0, MAX_AGENT_SCAN).toLowerCase();

  // Order is load-bearing. An iPhone agent also carries "like Mac OS X", and an
  // iPad's carries neither "iphone" nor "android" — testing the most specific
  // claim first is what keeps each device out of the next bucket down.
  if (probe.includes('ipad')) return 'ipad';
  if (probe.includes('iphone') || probe.includes('ipod')) return 'iphone';
  if (probe.includes('samsungbrowser') || SAMSUNG_MODEL.test(probe)) {
    return 'samsung';
  }
  if (probe.includes('android')) return 'android';
  if (probe.includes('macintosh') || probe.includes('mac os x')) return 'mac';
  if (probe.includes('windows')) return 'windows';
  return 'other';
}
