import mongoose, { isValidObjectId, Model, Types } from 'mongoose';

import { toTapClient } from './tap-client';
import { TrackingTap } from './schemas/tracking-tap.schema';

/**
 * #3109 — the key facts of a tap, copied onto the order (conversion) and onto
 * a missing-order claim so the chain member -> tap -> order survives after the
 * tap record itself expires. Ids, times, partner, flow and app build only:
 * never a link, a User-Agent or member contact data.
 */
export type TapSnapshotFields = {
  tap_id: Types.ObjectId;
  tap_occurred_at: Date;
  tap_partner: string;
  tap_flow: string;
  tap_client_platform?: string;
  tap_client_version?: string;
};

/** The order and claim fields a snapshot writes; for strip lists and specs. */
export const TAP_SNAPSHOT_FIELDS = [
  'tap_id',
  'tap_occurred_at',
  'tap_partner',
  'tap_flow',
  'tap_client_platform',
  'tap_client_version',
] as const satisfies readonly (keyof TapSnapshotFields)[];

/** The tap row fields a snapshot is built from. */
export const TAP_SNAPSHOT_SOURCE_FIELDS =
  '_id occurred_at partner flow result user_id client_platform client_version';

export type TapSnapshotSource = {
  _id?: unknown;
  occurred_at?: unknown;
  partner?: unknown;
  flow?: unknown;
  client_platform?: unknown;
  client_version?: unknown;
};

/** The snapshot of a tap row, or `undefined` when the row is incomplete. */
export function buildTapSnapshot(
  tap: TapSnapshotSource | null | undefined,
): TapSnapshotFields | undefined {
  if (!tap) return undefined;
  const id =
    tap._id instanceof Types.ObjectId
      ? tap._id
      : typeof tap._id === 'string' && isValidObjectId(tap._id)
        ? new Types.ObjectId(tap._id)
        : null;
  if (!id) return undefined;
  if (
    !(tap.occurred_at instanceof Date) ||
    Number.isNaN(tap.occurred_at.getTime())
  ) {
    return undefined;
  }
  const partner = typeof tap.partner === 'string' ? tap.partner.trim() : '';
  const flow = typeof tap.flow === 'string' ? tap.flow.trim() : '';
  if (!partner || !flow) return undefined;
  const snapshot: TapSnapshotFields = {
    tap_id: id,
    tap_occurred_at: tap.occurred_at,
    tap_partner: partner,
    tap_flow: flow,
  };
  // Same check as the tap write, so a snapshot can only carry a valid build.
  const client = toTapClient(tap.client_platform, tap.client_version);
  if (client) {
    snapshot.tap_client_platform = client.platform;
    snapshot.tap_client_version = client.version;
  }
  return snapshot;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The claim read sits on the member's submit; it uses the member index. */
const CLAIM_TAP_LOOKUP_MAX_TIME_MS = 500;

/**
 * #3109 — the tap a new missing-order claim copies onto itself: the member's
 * latest successful tap on this partner programme up to the end of the
 * purchase day (the date may carry no time). Served by
 * `tracking_tap_member_offer_time_v1`. Never throws: a claim is saved without
 * a snapshot when the tap log cannot answer.
 */
export async function readClaimTapSnapshot(
  tapModel: Pick<Model<TrackingTap>, 'findOne'> | undefined,
  claim: {
    userId: Types.ObjectId;
    partner: string;
    providerOfferId: number;
    purchaseDate: Date;
  },
): Promise<TapSnapshotFields | undefined> {
  try {
    if (!tapModel || typeof tapModel.findOne !== 'function') return undefined;
    if (!Number.isFinite(claim.providerOfferId)) return undefined;
    const tap = (await tapModel
      .findOne({
        user_id: claim.userId,
        offer_id: claim.providerOfferId,
        partner: claim.partner,
        result: 'success',
        occurred_at: mongoose.trusted({
          $lt: new Date(claim.purchaseDate.getTime() + DAY_MS),
        }),
      })
      .sort({ occurred_at: -1 })
      .select(TAP_SNAPSHOT_SOURCE_FIELDS)
      .maxTimeMS(CLAIM_TAP_LOOKUP_MAX_TIME_MS)
      .lean()) as TapSnapshotSource | null;
    return buildTapSnapshot(tap);
  } catch {
    return undefined;
  }
}
