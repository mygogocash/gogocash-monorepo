import { Types } from 'mongoose';

import { TapClientPlatform } from './tap-client';
import { TrackingTapFlow } from './schemas/tracking-tap.schema';

/**
 * #3109 — key tap facts copied onto a conversion or claim so the chain
 * survives tap clean-up. Tracing only; never a payment receipt.
 */
export type TapSnapshot = {
  tap_id: Types.ObjectId;
  tap_occurred_at: Date;
  tap_partner: string;
  tap_flow: TrackingTapFlow | string;
  tap_offer_id?: number;
  tap_client_platform?: TapClientPlatform;
  tap_client_version?: string;
};

/** Fields stripped from provider payloads before ingest (same class as user_id). */
export const TAP_SNAPSHOT_ATTRIBUTION_FIELDS = [
  'tap_id',
  'tap_occurred_at',
  'tap_partner',
  'tap_flow',
  'tap_offer_id',
  'tap_client_platform',
  'tap_client_version',
] as const;

export function tapSnapshotFromRow(
  row: {
    _id?: unknown;
    occurred_at?: unknown;
    partner?: unknown;
    flow?: unknown;
    offer_id?: unknown;
    client_platform?: unknown;
    client_version?: unknown;
  } | null,
): TapSnapshot | undefined {
  if (!row?._id || !(row.occurred_at instanceof Date)) return undefined;
  const id =
    row._id instanceof Types.ObjectId
      ? row._id
      : Types.ObjectId.isValid(String(row._id))
        ? new Types.ObjectId(String(row._id))
        : null;
  if (!id) return undefined;
  const snapshot: TapSnapshot = {
    tap_id: id,
    tap_occurred_at: row.occurred_at,
    tap_partner: typeof row.partner === 'string' ? row.partner : 'unknown',
    tap_flow: typeof row.flow === 'string' ? row.flow : 'unknown',
  };
  if (typeof row.offer_id === 'number' && Number.isFinite(row.offer_id)) {
    snapshot.tap_offer_id = row.offer_id;
  }
  if (typeof row.client_platform === 'string') {
    snapshot.tap_client_platform = row.client_platform as TapClientPlatform;
  }
  if (typeof row.client_version === 'string') {
    snapshot.tap_client_version = row.client_version;
  }
  return snapshot;
}
