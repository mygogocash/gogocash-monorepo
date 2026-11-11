import mongoose from 'mongoose';
import { canonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';

import {
  CONVERSION_CAP_IDENTITY_FIELDS,
  conversionOfferJoin,
  isManualCatalogConversion,
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapReader,
} from './conversion-offer-identity.util';
import { UPSIZE_SNAPSHOT_FIELDS, upsizeSnapshotFor } from './upsize-max-cap';

export type UpsizeSnapshotOutcome =
  | 'disabled'
  | 'missing'
  | 'manual'
  | 'offer_missing'
  | 'already_decided'
  | 'stamped';

/** The conversion read and write the stamp makes; a Mongoose model fits. */
export type UpsizeSnapshotConversionStore = {
  findOne: (
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ) => { lean: () => PromiseLike<unknown> };
  updateOne: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ) => PromiseLike<unknown>;
};

/**
 * The stored row a conversion payload was written to, addressed the way the
 * lifecycle writer addresses it: legacy Involve rows by `conversion_id`,
 * everything else by the provider tuple.
 */
function storedRowFilter(
  conversion: Record<string, unknown>,
): Record<string, unknown> {
  const address = canonicalConversionAddress(conversion);
  return address.source === 'involve' &&
    conversion.conversion_id !== undefined &&
    conversion.conversion_id !== null
    ? { conversion_id: conversion.conversion_id }
    : { ...address };
}

/**
 * #2845 — save the upsize Max cap decision on a purchase, once.
 *
 * Runs after the ingest write, from the STORED row (its purchase time and
 * catalogue identity), against the offer as it is now. The write is guarded by
 * `upsize_window_matched: { $exists: false }`, so a re-ingest, a provider
 * retry or a racing writer can never replace a decision already saved, even
 * if admin has since edited or reused the offer's upsize fields.
 *
 * Nothing is written while the upsize cap is not enforced, and manual-link
 * purchases are skipped: their cap is the click-time snapshot.
 *
 * Nothing is written either when the purchase's offer cannot be found. That
 * is not a decision: offers can be deleted and restored, and ingest does not
 * require one to exist. Saving "outside the window" then would be final, the
 * write-once guard would refuse the correction, and the purchase would stay
 * on the base cap. Left undecided, it reads the live offer like a purchase
 * from before snapshots, and the next ingest of it tries again.
 */
export async function stampUpsizeMaxCapSnapshot(
  deps: {
    conversionModel: UpsizeSnapshotConversionStore;
    offerModel: OfferMaxCapReader;
    enforceFrom: Date | null;
    now?: () => Date;
  },
  conversion: Record<string, unknown>,
): Promise<UpsizeSnapshotOutcome> {
  if (!deps.enforceFrom) return 'disabled';
  const row = (await deps.conversionModel
    .findOne(storedRowFilter(conversion), {
      _id: 1,
      ...Object.fromEntries(
        [...CONVERSION_CAP_IDENTITY_FIELDS, ...UPSIZE_SNAPSHOT_FIELDS].map(
          (field) => [field, 1 as const],
        ),
      ),
    })
    .lean()) as (ConversionCapIdentity & { _id?: unknown }) | null;
  if (!row || row._id === undefined) return 'missing';
  if (row.upsize_window_matched !== undefined) return 'already_decided';
  if (isManualCatalogConversion(row)) return 'manual';

  const index = await loadOfferMaxCapIndex(deps.offerModel, [row]);
  const join = conversionOfferJoin(row);
  const offer = join === null ? undefined : index.get(join.key);
  if (!offer) return 'offer_missing';
  const snapshot = upsizeSnapshotFor({
    offer,
    datetimeConversion: row.datetime_conversion as
      Date | string | number | null | undefined,
    enforceFrom: deps.enforceFrom,
    now: deps.now ? deps.now() : new Date(),
  });
  const result = (await deps.conversionModel.updateOne(
    {
      _id: row._id,
      upsize_window_matched: mongoose.trusted({ $exists: false }),
    },
    { $set: snapshot },
  )) as { modifiedCount?: number } | null;
  return (result?.modifiedCount ?? 0) > 0 ? 'stamped' : 'already_decided';
}
