import { BadRequestException } from '@nestjs/common';
import { isIP } from 'node:net';

/** True when `url`'s protocol is plain http(s), never a credential-embedding scheme like `javascript:` or `intent:`. */
function hasSafeTrackingProtocol(url: URL): boolean {
  return url.protocol === 'https:' || url.protocol === 'http:';
}

/** True when `url` carries a `user:pass@host` component. */
function hasEmbeddedCredentials(url: URL): boolean {
  return Boolean(url.username || url.password);
}

/** Reject literal loopback/private/reserved destinations in a customer link. */
function hasUnsafeDestinationHost(url: URL): boolean {
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (isIP(host) === 6) {
    return (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe8') ||
      host.startsWith('fe9') ||
      host.startsWith('fea') ||
      host.startsWith('feb') ||
      host.startsWith('::ffff:127.') ||
      host.startsWith('::ffff:10.') ||
      host.startsWith('::ffff:192.168.') ||
      host.startsWith('::ffff:172.')
    );
  }
  return false;
}

/**
 * Shared predicate behind both tracking-link guards in this directory: only
 * an absolute http(s) URL with no embedded credentials may be treated as
 * safe. `assertSafeTrackingLink` (write-time gate, below) and
 * `safeCouponDestination` (offer.service.ts's read-time filter) both parse
 * with `new URL()` and apply this exact rule — one throwing, one returning
 * null — so the rule itself lives here once.
 */
export function safeTrackingUrlOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return hasSafeTrackingProtocol(url) &&
      !hasEmbeddedCredentials(url) &&
      !hasUnsafeDestinationHost(url)
      ? trimmed
      : null;
  } catch {
    return null;
  }
}

/**
 * Write-time gate for `Offer.tracking_link` on the ADMIN write paths —
 * `PATCH /admin/update-offer/:id` and `POST /offer`. Only an absolute http(s)
 * URL with no embedded credentials may persist through them.
 *
 * NOT a single gate for the field, and do not describe it as one. Four
 * partner-feed writers account for most `tracking_link` writes:
 *   - admin/commission-management/commission-management.service.ts (`$set: patch`
 *     straight from `provider.refreshOffer`)
 *   - affiliate/affiliate-commercial-sync.ts (shared Optimise, Involve, and
 *     Accesstrade synchronizer fence)
 *   - involve-xtra/involve-xtra.mappers.ts
 *
 * THE READ-SIDE GATES ARE LOAD-BEARING — DO NOT DELETE THEM AS REDUNDANT.
 * `safeHttpUrl` (apps/app/src/api/safeHttpUrl.ts) is the last check before
 * `Linking.openURL` and the only one every write path sits behind;
 * `safeCouponDestination` (offer.service.ts) is a narrower read gate on the
 * coupon shape. This function is defence for the one writer with a human in
 * the loop, not a replacement for either.
 *
 * The durable fix is a gate at the schema or shared-mapper layer, so every
 * writer is behind it by construction. Until that lands, all three stay.
 */
export function assertSafeTrackingLink(
  value: string,
  field = 'tracking_link',
): string {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new BadRequestException(
      `${field} must be an absolute http or https URL`,
    );
  }
  if (!hasSafeTrackingProtocol(url)) {
    throw new BadRequestException(
      `${field} must be an absolute http or https URL`,
    );
  }
  if (hasEmbeddedCredentials(url)) {
    throw new BadRequestException(
      `${field} must not contain embedded credentials`,
    );
  }
  if (hasUnsafeDestinationHost(url)) {
    throw new BadRequestException(
      `${field} must not target a loopback, private, or reserved host`,
    );
  }
  return trimmed;
}
