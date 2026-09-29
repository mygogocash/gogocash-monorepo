import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { isTrustedInvolveTrackingLink } from 'src/affiliate/tracking-link-authority';

/**
 * Pure destination-identity helpers for the Involve affiliate mint path:
 * URL canonicalisation, tracking-host trust, and the hashes that key the
 * deeplink cache and the distributed mint reservation. Moved verbatim from
 * `InvolveService`; the hashes are persisted identity keys, so any change here
 * is a data migration, not a refactor.
 */
export const AFFILIATE_SOURCE = 'involve';
const GENERAL_DESTINATION_SENTINEL =
  'gogocash:affiliate:general-destination:v1';

export type DestinationIdentity = {
  source: typeof AFFILIATE_SOURCE;
  user_id: Types.ObjectId;
  offer_id: number;
  merchant_id: number;
  destination_hash: string;
  destination_url: string;
};

function canonicalCredentialFreeHttpUrl(
  value: unknown,
  allowEmpty: boolean,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return allowEmpty ? '' : null;
  try {
    const url = new URL(trimmed);
    const safeProtocol = url.protocol === 'https:' || url.protocol === 'http:';
    if (!safeProtocol || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function canonicalRequestedDestination(value: unknown): string {
  const canonical = canonicalCredentialFreeHttpUrl(value, true);
  if (canonical === null) {
    throw new BadRequestException(
      'deeplink must be empty or a credential-free HTTP(S) URL',
    );
  }
  return canonical;
}

/**
 * #2153 — raised when the provider answered but WE refused the tracking URL it
 * returned. A distinct type, not a bare `BadGatewayException`, because the mint
 * reservation must be able to tell this apart from a provider outage: here the
 * provider demonstrably acted and we discarded the result, so the attempt is
 * not ambiguous and must not take the permanent `provider_started` fence.
 *
 * Extends `BadGatewayException` with the same string payload it used to throw,
 * so every existing caller and assertion sees an unchanged 502 shape.
 */
export class ProviderTrackingUrlRejected extends BadGatewayException {}

export function canonicalTrackedDestination(value: unknown): string {
  const canonical = canonicalCredentialFreeHttpUrl(value, false);
  if (canonical === null) {
    throw new ProviderTrackingUrlRejected(
      'Affiliate provider returned an invalid tracking URL',
    );
  }
  return canonical;
}

export function trustedInvolveTrackingDestination(value: unknown): string {
  const canonical = canonicalTrackedDestination(value);
  if (!isTrustedInvolveTrackingLink(canonical)) {
    throw new ProviderTrackingUrlRejected(
      'Affiliate provider returned an untrusted tracking URL',
    );
  }
  return canonical;
}

function destinationHash(destination: string): string {
  return createHash('sha256').update(destination, 'utf8').digest('hex');
}

export function destinationIdentityHash(destination: string): string {
  return destinationHash(
    destination ? destination : GENERAL_DESTINATION_SENTINEL,
  );
}

export function reservationId(identity: DestinationIdentity): string {
  return destinationHash(
    [
      identity.source,
      identity.user_id.toHexString(),
      identity.offer_id,
      identity.merchant_id,
      identity.destination_hash,
    ].join(':'),
  );
}
