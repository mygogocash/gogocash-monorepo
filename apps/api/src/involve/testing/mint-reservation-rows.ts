import { createHash } from 'node:crypto';

import type { Types } from 'mongoose';

import {
  MINT_RESERVATION_LEASE_MS,
  type MintReservationRow,
} from '../involve-mint-reservation.port';
import {
  AFFILIATE_MINT_RESERVATION_RETENTION_MS,
  type AffiliateMintReservation,
} from '../schemas/affiliate-mint-reservation.schema';

/**
 * A member's id a seed row asks the store to keep as text, not as the
 * store's id type: how a reservation written by hand holds one. Only a seed
 * row carries it; the port never answers one (it answers `null`).
 */
type TextMemberId = { readonly storedAsText: string };

export const textMemberId = (hex: string): TextMemberId => ({
  storedAsText: hex,
});

export function isTextMemberId(value: unknown): value is TextMemberId {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).length === 1 &&
    typeof (value as { storedAsText?: unknown }).storedAsText === 'string'
  );
}

/** A mint's identity as `InvolveService` builds it (`destinationIdentity`). */
export type MintIdentity = {
  source: 'involve';
  user_id: Types.ObjectId;
  offer_id: number;
  merchant_id: number;
  destination_hash: string;
  destination_url: string;
};

/** The reservation id the service gives an identity (`reservationId`). */
export function mintReservationIdOf(identity: MintIdentity): string {
  return createHash('sha256')
    .update(
      [
        identity.source,
        identity.user_id.toHexString(),
        identity.offer_id,
        identity.merchant_id,
        identity.destination_hash,
      ].join(':'),
      'utf8',
    )
    .digest('hex');
}

/**
 * A freshly taken reservation as the store holds it, the member's id as an
 * ObjectId. Until #6465 Part 8 the service built this row itself
 * (`newReservation`); since then the port's adapter builds it, so specs that
 * seed a store use this copy of that shape.
 */
export function storedMintReservation(
  identity: MintIdentity,
  ownerToken: string,
  attemptToken: string,
  now = new Date(),
): AffiliateMintReservation {
  return {
    _id: mintReservationIdOf(identity),
    source: identity.source,
    user_id: identity.user_id,
    offer_id: identity.offer_id,
    merchant_id: identity.merchant_id,
    destination_hash: identity.destination_hash,
    destination_url: identity.destination_url,
    status: 'reserved',
    owner_token: ownerToken,
    attempt_token: attemptToken,
    lease_expires_at: new Date(now.getTime() + MINT_RESERVATION_LEASE_MS),
    expires_at: new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ),
    created_at: now,
    updated_at: now,
  };
}

/**
 * The same reservation as the port answers it, the member's id as its hex
 * (`MintReservationRow`), for specs that hand a row to the service as the
 * port would.
 */
export function mintReservationRow(
  identity: MintIdentity,
  ownerToken: string,
  attemptToken: string,
  now = new Date(),
): MintReservationRow {
  return {
    ...storedMintReservation(identity, ownerToken, attemptToken, now),
    user_id: identity.user_id.toHexString(),
  };
}
