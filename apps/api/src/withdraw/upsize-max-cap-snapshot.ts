import { canonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';

import {
  conversionOfferJoin,
  isManualCatalogConversion,
  loadOfferMaxCapIndex,
  type OfferMaxCapReader,
} from './conversion-offer-identity.util';
import type { ConversionTermsStorePort } from './conversion-terms-store.port';
import { upsizeSnapshotFor } from './upsize-max-cap';

export type UpsizeSnapshotOutcome =
  | 'disabled'
  | 'missing'
  | 'manual'
  | 'offer_missing'
  | 'already_decided'
  | 'stamped';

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
 *
 * #6405 Part 34a, PR B: the row read and the guarded write go through
 * `ConversionTermsStorePort` (`readUpsizeRow`, `stampUpsizeOnce`); the offer
 * read stays on `offerModel`.
 */
export async function stampUpsizeMaxCapSnapshot(
  deps: {
    store: ConversionTermsStorePort;
    offerModel: OfferMaxCapReader;
    enforceFrom: Date | null;
    now?: () => Date;
  },
  conversion: Record<string, unknown>,
): Promise<UpsizeSnapshotOutcome> {
  if (!deps.enforceFrom) return 'disabled';
  const row = await deps.store.readUpsizeRow(storedRowFilter(conversion));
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
  return (await deps.store.stampUpsizeOnce(row._id, snapshot))
    ? 'stamped'
    : 'already_decided';
}
