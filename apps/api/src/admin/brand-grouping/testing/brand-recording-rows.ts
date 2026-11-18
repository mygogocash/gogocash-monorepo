import { Module } from '@nestjs/common';
import type { Connection } from 'mongoose';

import { StoredMediaService } from 'src/media/stored-media.service';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from 'src/policy/policy-integrity-fence.service';

import { fixedId, type Row } from './recorded-effects';

/**
 * Synthetic rows the brand grouping and brand join recorded specs seed (#6402
 * Part 35). Every name is "Synthetic ...", every address is `.invalid`, every
 * id comes from `fixedId`. Test-only: no production file imports this.
 */
export const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');

/**
 * The one origin a brand logo or cover may come from in these specs. A stored
 * image is shown only when its origin is the bucket's (`trustedMediaUrl`), so
 * the specs point the bucket at a name that cannot resolve.
 */
const MEDIA_ORIGIN = 'https://media.example.invalid';
export const mediaUrl = (name: string) => `${MEDIA_ORIGIN}/${name}`;
export const RECORDED_ENV = {
  JWT_ADMIN_SECRET: 'recorded-secret',
  R2_PUBLIC_BASE_URL: MEDIA_ORIGIN,
};

export const offerId = (n: number) => fixedId(1, n);
export const brandId = (n: number) => fixedId(2, n);
const routeId = (n: number) => fixedId(3, n);
export const groupingId = (n: number) => fixedId(4, n);
export const joinId = (n: number) => fixedId(5, n);
const STATE_ID = fixedId(6, 1);

/** A partner row: a link of a brand, or a campaign Find returned. */
export function offerRow(n: number, row: Row): Row {
  return {
    _id: offerId(n),
    merchant_id: n,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

export function brandRow(n: number, name: string, row: Row = {}): Row {
  return {
    _id: brandId(n),
    brand_name: name,
    brand_slug: name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, ''),
    description: '',
    disabled: false,
    default_country: 'TH',
    is_global: false,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

export function routeRow(
  n: number,
  brand: number,
  offer: number,
  country: string,
): Row {
  return {
    _id: routeId(n),
    brand_id: brandId(brand),
    integration_id: offerId(offer),
    country,
    priority: 100,
    enabled: true,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
  };
}

/** The durable marker the integrity switch reads: ready at version 2. */
export const READY_STATE: Row = {
  _id: STATE_ID,
  key: CATEGORY_INTEGRITY_STATE_KEY,
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
  status: 'ready',
  write_epoch: 0,
  applied_at: SEEDED_AT,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

/**
 * Every collection a step may change is emptied and filled again before the
 * step, so a step never starts from what an earlier one left. Rows go in
 * through a connection that does not monitor commands.
 */
export async function replaceRows(
  side: Connection,
  collection: string,
  rows: readonly Row[],
): Promise<void> {
  await side.collection(collection).deleteMany({});
  if (rows.length > 0) {
    await side
      .collection(collection)
      .insertMany(rows.map((row) => ({ ...row })));
  }
}

/**
 * A stand-in for `MediaModule`: the category integrity module imports it, and
 * no route recorded here stores or deletes an image.
 */
@Module({
  providers: [
    {
      provide: StoredMediaService,
      useValue: {
        prepareCommandOwned: async () => {
          throw new Error('Unexpected media upload in a recorded spec');
        },
        putCommandOwned: async () => {
          throw new Error('Unexpected media upload in a recorded spec');
        },
        deleteCommandOwnedStrict: async () => undefined,
        deleteStored: async () => undefined,
      },
    },
  ],
  exports: [StoredMediaService],
})
export class StoredMediaStandInModule {}
