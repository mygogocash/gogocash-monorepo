import { Types } from 'mongoose';

import type { TapClientPlatform } from './tap-client';
import type { TrackingTapFlow } from './schemas/tracking-tap.schema';

/**
 * #3109 — key tap facts copied onto a conversion or missing-order claim so the
 * secured chain survives tap TTL cleanup. Counts/ids only; never a URL or UA.
 */
export type TapSnapshotFields = {
  tap_id: Types.ObjectId;
  tap_occurred_at: Date;
  tap_partner: string;
  tap_flow: TrackingTapFlow | string;
  tap_client_platform?: TapClientPlatform;
  tap_client_version?: string;
};

export type TapSnapshotSource = {
  _id: Types.ObjectId | string;
  occurred_at: Date;
  partner: string;
  flow: string;
  client_platform?: TapClientPlatform | string;
  client_version?: string;
};

export function buildTapSnapshot(
  tap: TapSnapshotSource,
): TapSnapshotFields | undefined {
  const id =
    typeof tap._id === 'string'
      ? Types.ObjectId.isValid(tap._id)
        ? new Types.ObjectId(tap._id)
        : null
      : tap._id;
  if (!id) return undefined;
  if (!(tap.occurred_at instanceof Date)) return undefined;
  if (typeof tap.partner !== 'string' || !tap.partner.trim()) return undefined;
  if (typeof tap.flow !== 'string' || !tap.flow.trim()) return undefined;

  const snapshot: TapSnapshotFields = {
    tap_id: id,
    tap_occurred_at: tap.occurred_at,
    tap_partner: tap.partner.trim(),
    tap_flow: tap.flow.trim(),
  };
  if (
    typeof tap.client_platform === 'string' &&
    tap.client_platform.trim() &&
    typeof tap.client_version === 'string' &&
    tap.client_version.trim()
  ) {
    snapshot.tap_client_platform = tap.client_platform as TapClientPlatform;
    snapshot.tap_client_version = tap.client_version.trim();
  }
  return snapshot;
}
