import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { TrackingLivenessInflightJobError } from './involve-tracking-liveness-errors';
import type {
  InvolveTrackingLivenessPort,
  OfferUpdateResult,
} from './involve-tracking-liveness.port';

/**
 * The contract every `InvolveTrackingLivenessPort` adapter keeps (#6398 Part 4
 * PR B). The MongoDB adapter runs it now; a later store runs the same suite.
 */

export type TrackingLivenessStoreFault =
  | 'offer-read'
  | 'offer-write'
  | 'offer-aggregate-sync'
  | 'offer-count-sync'
  | 'run-read'
  | 'run-write'
  | 'run-findOne-sync'
  | 'run-index';

export interface InvolveTrackingLivenessContractHarness {
  port(): InvolveTrackingLivenessPort;
  reset(): Promise<void>;
  seedOffer(row: Record<string, unknown>): Promise<void>;
  seedRun(row: Record<string, unknown>): Promise<void>;
  offers(): Promise<Record<string, unknown>[]>;
  runs(): Promise<Record<string, unknown>[]>;
  broken(fault: TrackingLivenessStoreFault): InvolveTrackingLivenessPort;
  recordListHealthCommands(run: () => Promise<unknown>): Promise<string[]>;
  /**
   * False when `offers.(source, offer_id)` enforces a unique index (Postgres `offers.source_1_offer_id_1`).
   */
  supportsDuplicateOfferIdentity?: boolean;
}

const OFFER = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OTHER = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const OFFER_3 = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const OFFER_4 = 'aaaaaaaaaaaaaaaaaaaaaaa4';
const OFFER_5 = 'aaaaaaaaaaaaaaaaaaaaaaa5';
const OFFER_6 = 'aaaaaaaaaaaaaaaaaaaaaaa6';
const OFFER_7 = 'aaaaaaaaaaaaaaaaaaaaaaa7';
const OFFER_8 = 'aaaaaaaaaaaaaaaaaaaaaaa8';
const OFFER_9 = 'aaaaaaaaaaaaaaaaaaaaaaa9';
const OFFER_10 = 'aaaaaaaaaaaaaaaaaaaaaaa0';
const OFFER_11 = 'aaaaaaaaaaaaaaaaaaaaaa11';
const OFFER_12 = 'aaaaaaaaaaaaaaaaaaaaaa12';
const OFFER_13 = 'aaaaaaaaaaaaaaaaaaaaaa13';
const OFFER_14 = 'aaaaaaaaaaaaaaaaaaaaaa14';
const OFFER_15 = 'aaaaaaaaaaaaaaaaaaaaaa15';
const OFFER_16 = 'aaaaaaaaaaaaaaaaaaaaaa16';
const OFFER_17 = 'aaaaaaaaaaaaaaaaaaaaaa17';
const OFFER_18 = 'aaaaaaaaaaaaaaaaaaaaaa18';
const OFFER_19 = 'aaaaaaaaaaaaaaaaaaaaaa19';
const RUN = 'bbbbbbbbbbbbbbbbbbbbbbb1';
const OTHER_RUN = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const RUN_3 = 'bbbbbbbbbbbbbbbbbbbbbbb3';
const RUN_4 = 'bbbbbbbbbbbbbbbbbbbbbbb4';
const RUN_5 = 'bbbbbbbbbbbbbbbbbbbbbbb5';

const NOW = new Date('2026-11-17T05:00:00.000Z');

async function withFakeDateAt<T>(at: Date, body: () => Promise<T>): Promise<T> {
  jest.useFakeTimers({
    now: at,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
  try {
    return await body();
  } finally {
    jest.useRealTimers();
  }
}

function liveOfferSeed(
  id: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(id),
    source: 'involve',
    offer_id: Number.parseInt(id.slice(-2), 16),
    merchant_id: 100,
    offer_name: `Shop ${id.slice(-2)}`,
    disabled: false,
    status: 'approved',
    partner_availability: 'available',
    cashback_allowed: null,
    ...extra,
  };
}

function omitFields(
  row: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const copy = { ...row };
  for (const field of fields) {
    delete copy[field];
  }
  return copy;
}

function runSeed(
  id: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(id),
    kind: 'catalog_probe',
    status: 'queued',
    total: 0,
    completed: 0,
    counts: {},
    error_code: null,
    started_at: null,
    finished_at: null,
    progressed_at: NOW,
    actor_type: 'admin',
    actor_id: 'admin-1',
    actor_label: 'ops',
    country_set: 'all',
    ...extra,
  };
}

export function describeInvolveTrackingLivenessPortContract(
  name: string,
  harness: () => InvolveTrackingLivenessContractHarness,
): void {
  describe(`InvolveTrackingLivenessPort contract: ${name}`, () => {
    let h: InvolveTrackingLivenessContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('findOfferById answers null when the row is missing, even with another row stored', async () => {
      await h.seedOffer(liveOfferSeed(OTHER, { offer_id: 99 }));
      await expect(
        h.port().findOfferById(new Types.ObjectId(OFFER)),
      ).resolves.toBeNull();
    });

    it('findOfferById answers the named plain row when a decoy is stored first', async () => {
      await h.seedOffer(
        liveOfferSeed(OTHER, { offer_id: 99, offer_name: 'Decoy' }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, { offer_id: 42, offer_name: 'Shop' }),
      );
      const row = await h.port().findOfferById(new Types.ObjectId(OFFER));
      expectPlainRow(row);
      expect(row).toMatchObject({ offer_id: 42, offer_name: 'Shop' });
    });

    it('findRunById answers null when the row is missing, even with another run stored', async () => {
      await h.seedRun(runSeed(OTHER_RUN, { status: 'succeeded' }));
      await expect(
        h.port().findRunById(new Types.ObjectId(RUN)),
      ).resolves.toBeNull();
    });

    it('findRunById answers the named plain row when a decoy is stored first', async () => {
      await h.seedRun(
        runSeed(OTHER_RUN, { status: 'succeeded', actor_label: 'decoy' }),
      );
      await h.seedRun(runSeed(RUN, { actor_label: 'target' }));
      const row = await h.port().findRunById(new Types.ObjectId(RUN));
      expectPlainRow(row);
      expect(row).toMatchObject({ actor_label: 'target' });
    });

    it('countCatalogOffers answers zero on an empty store and filters out decoys stored first', async () => {
      await expect(
        h.port().countCatalogOffers({ source: 'involve' }),
      ).resolves.toBe(0);

      await h.seedOffer(
        liveOfferSeed(OTHER, {
          source: 'optimise',
          partner_availability: 'unavailable',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_3, {
          source: 'involve',
          partner_availability: 'available',
        }),
      );
      await h.seedOffer(
        omitFields(
          liveOfferSeed(OFFER_4, {
            source: 'involve',
          }),
          ['partner_availability'],
        ),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          source: 'involve',
          partner_availability: 'unavailable',
        }),
      );

      await expect(
        h.port().countCatalogOffers({
          source: 'involve',
          partner_availability: 'unavailable',
        }),
      ).resolves.toBe(1);
      await expect(
        h.port().countCatalogOffers({ source: 'involve' }),
      ).resolves.toBe(3);

      await h.reset();
      await h.seedOffer(
        liveOfferSeed(OTHER, {
          source: 'involve',
          tracking_hop_class: 'merchant',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_3, {
          source: 'involve',
          tracking_hop_class: null,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_4, {
          source: 'involve',
          disabled: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_5, {
          source: 'involve',
          status: 'pending_review',
        }),
      );
      await h.seedOffer(
        omitFields(liveOfferSeed(OFFER), ['source', 'disabled', 'status']),
      );
      const neverProbedFilter = {
        source: { $in: ['involve', null] },
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        tracking_hop_class: { $exists: false },
      };
      await expect(
        h.port().countCatalogOffers(neverProbedFilter),
      ).resolves.toBe(1);
      const neverProbedPage = await h
        .port()
        .listHealthPage(neverProbedFilter, 1, 10);
      expectPlainRow(neverProbedPage);
      expect(neverProbedPage.map((r) => String(r._id))).toEqual([OFFER]);
    });

    const catalogFilterContractRows = (): Record<string, unknown>[] => {
      const t5 = new Date('2026-11-16T05:00:00.000Z');
      const t4 = new Date('2026-11-16T04:00:00.000Z');
      const t3 = new Date('2026-11-16T03:00:00.000Z');
      const t2 = new Date('2026-11-16T02:00:00.000Z');
      const t1 = new Date('2026-11-16T01:00:00.000Z');
      const t0 = new Date('2026-11-16T00:30:00.000Z');
      const t00 = new Date('2026-11-16T00:15:00.000Z');
      return [
        liveOfferSeed(OTHER, {
          source: 'manual',
          is_global: true,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          offer_id: 777,
          offer_name: 'Promo 777 Manual',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
          tracking_hop_probed_at: t4,
        }),
        liveOfferSeed(OFFER_3, {
          source: 'involve',
          disabled: true,
          is_global: true,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          offer_id: 777,
          offer_name: 'Promo 777 Disabled',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
          tracking_hop_probed_at: t4,
        }),
        liveOfferSeed(OFFER_4, {
          source: 'involve',
          status: 'pending_review',
          is_global: true,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          offer_id: 777,
          offer_name: 'Promo 777 Pending',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
          tracking_hop_probed_at: t4,
        }),
        liveOfferSeed(OFFER_5, {
          source: 'involve',
          status: 'rejected',
          is_global: true,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          offer_id: 777,
          offer_name: 'Promo 777 Rejected',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
          tracking_hop_probed_at: t4,
        }),
        liveOfferSeed(OFFER_6, {
          source: 'involve',
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          offer_id: 777,
          offer_name: 'Promo 777 MissingGeo',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
          tracking_hop_probed_at: t4,
        }),
        liveOfferSeed(OFFER_16, {
          source: 'involve',
          is_global: false,
          countries_iso: ['VN'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          offer_id: 777,
          offer_name: 'Promo 777 VN',
          offer_name_display: 'Promo Display 777 VN',
          provider_offer_id: 777,
          tracking_hop_probed_at: t4,
        }),
        liveOfferSeed(OFFER_8, {
          source: 'involve',
          is_global: true,
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          offer_id: 777,
          offer_name: 'Shop 777',
          tracking_hop_probed_at: new Date('2026-11-16T04:40:00.000Z'),
        }),
        liveOfferSeed(OFFER_15, {
          source: 'involve',
          is_global: true,
          countries_iso: ['VN'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          offer_id: 777,
          offer_name: 'Promo 777 GlobalVN',
          offer_name_display: 'Display 777 GlobalVN',
          provider_offer_id: 777,
          tracking_hop_probed_at: t5,
        }),
        liveOfferSeed(OFFER_9, {
          source: 'involve',
          is_global: true,
          countries_iso: ['TH'],
          partner_availability: 'available',
          offer_id: 777,
          offer_name: 'Shop 777',
          offer_name_display: 'Display 777',
          provider_offer_id: 777,
          tracking_hop_probed_at: new Date('2026-11-16T04:30:00.000Z'),
        }),
        omitFields(
          liveOfferSeed(OFFER_10, {
            source: 'involve',
            is_global: true,
            countries_iso: ['TH'],
            tracking_hop_class: 'merchant',
            offer_id: 777,
            offer_name: 'Shop 777',
            offer_name_display: 'Display 777',
            provider_offer_id: 777,
            tracking_hop_probed_at: new Date('2026-11-16T04:20:00.000Z'),
          }),
          ['partner_availability'],
        ),
        liveOfferSeed(OFFER_12, {
          source: 'involve',
          is_global: true,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          offer_id: 999,
          offer_name: 'Unmatched Brand',
          tracking_hop_probed_at: new Date('2026-11-16T04:10:00.000Z'),
        }),
        omitFields(
          liveOfferSeed(OFFER, {
            offer_id: 901,
            offer_name: 'Promo 777 Deal',
            is_global: true,
            countries_iso: ['TH'],
            tracking_hop_class: 'merchant',
            partner_availability: 'available',
            tracking_hop_probed_at: t4,
          }),
          ['source', 'disabled', 'status'],
        ),
        liveOfferSeed(OFFER_7, {
          source: null,
          offer_id: 902,
          offer_name: 'Alpha Brand',
          is_global: false,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          provider_offer_id: 777,
          tracking_hop_probed_at: t3,
        }),
        liveOfferSeed(OFFER_11, {
          source: 'accesstrade',
          offer_id: 903,
          offer_name: 'Beta Brand',
          offer_name_display: 'Promo Display 777',
          is_global: false,
          countries_iso: ['INTERNATIONAL'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          tracking_hop_probed_at: t2,
        }),
        liveOfferSeed(OFFER_13, {
          source: 'impact',
          offer_id: 777,
          offer_name: 'Gamma Brand',
          is_global: false,
          countries_iso: ['GLOBAL'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          tracking_hop_probed_at: t1,
        }),
        liveOfferSeed(OFFER_14, {
          source: 'optimise',
          offer_id: 904,
          offer_name: 'Delta 777 Optimise',
          is_global: false,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          tracking_hop_probed_at: t0,
        }),
        liveOfferSeed(OFFER_17, {
          source: 'involve',
          offer_id: 905,
          offer_name: 'Epsilon 777 Multi',
          is_global: false,
          countries_iso: ['VN', 'TH'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          tracking_hop_probed_at: t00,
        }),
        liveOfferSeed(OFFER_18, {
          source: 'involve',
          offer_id: 906,
          offer_name: 'Local TH Brand',
          offer_name_display: 'Promo Display Local TH',
          is_global: false,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
          tracking_hop_probed_at: new Date('2026-11-16T00:05:00.000Z'),
        }),
      ];
    };

    const promoSearchOr: Record<string, unknown>[] = [
      { offer_name: { $regex: 'promo', $options: 'i' } },
      { offer_name_display: { $regex: 'promo', $options: 'i' } },
    ];

    const numericSearchOr: Record<string, unknown>[] = [
      { offer_name: { $regex: '777', $options: 'i' } },
      { offer_name_display: { $regex: '777', $options: 'i' } },
      { offer_id: 777 },
      { provider_offer_id: 777 },
    ];

    const catalogGeoOnlyFilter: Record<string, unknown> = {
      source: {
        $in: ['involve', 'accesstrade', 'optimise', 'impact', null],
      },
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      $and: [
        {
          $or: [
            { is_global: true },
            { countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] } },
          ],
        },
      ],
    };

    const catalogFullFilter: Record<string, unknown> = {
      ...catalogGeoOnlyFilter,
      countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] },
      tracking_hop_class: 'merchant',
      partner_availability: 'available',
      $or: numericSearchOr,
    };

    const catalogSearchNoMarketFilter: Record<string, unknown> = {
      ...catalogGeoOnlyFilter,
      $or: promoSearchOr,
    };

    const catalogNumericSearchNoMarketFilter: Record<string, unknown> = {
      ...catalogGeoOnlyFilter,
      $or: numericSearchOr,
    };

    const catalogSearchOutsideMarketFilter: Record<string, unknown> = {
      ...catalogGeoOnlyFilter,
      countries_iso: { $in: ['VN', 'INTERNATIONAL', 'GLOBAL'] },
      $or: promoSearchOr,
    };

    const catalogFenceFilter: Record<string, unknown> = {
      source: {
        $in: ['involve', 'accesstrade', 'optimise', 'impact', null],
      },
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      $and: [{ _id: { $in: [] } }],
    };

    const catalogFencePromoSearchFilter: Record<string, unknown> = {
      ...catalogFenceFilter,
      $or: promoSearchOr,
    };

    const catalogFenceNumericSearchFilter: Record<string, unknown> = {
      ...catalogFenceFilter,
      $or: numericSearchOr,
    };

    const catalogFenceNumericMarketSearchFilter: Record<string, unknown> = {
      ...catalogFenceFilter,
      countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] },
      $or: numericSearchOr,
    };

    it('countCatalogOffers evaluates caller geo, market, hop_class, availability, search, and null source filters', async () => {
      if (h.supportsDuplicateOfferIdentity === false) return;
      for (const row of catalogFilterContractRows()) {
        await h.seedOffer(row);
      }

      await expect(
        h.port().countCatalogOffers(catalogGeoOnlyFilter),
      ).resolves.toBe(12);
      await expect(
        h.port().countCatalogOffers(catalogFullFilter),
      ).resolves.toBe(6);
      await expect(
        h.port().countCatalogOffers(catalogSearchNoMarketFilter),
      ).resolves.toBe(4);
      await expect(
        h.port().countCatalogOffers(catalogNumericSearchNoMarketFilter),
      ).resolves.toBe(10);
      await expect(
        h.port().countCatalogOffers(catalogSearchOutsideMarketFilter),
      ).resolves.toBe(2);
      await expect(
        h.port().countCatalogOffers(catalogFenceFilter),
      ).resolves.toBe(0);
      await expect(
        h.port().countCatalogOffers(catalogFencePromoSearchFilter),
      ).resolves.toBe(0);
      await expect(
        h.port().countCatalogOffers(catalogFenceNumericSearchFilter),
      ).resolves.toBe(0);
      await expect(
        h.port().countCatalogOffers(catalogFenceNumericMarketSearchFilter),
      ).resolves.toBe(0);
    });

    it('listHealthPage filters decoys, orders $switch ranks + probed_at desc, paginates, and returns plain rows', async () => {
      const older = new Date('2026-11-16T01:00:00.000Z');
      const newer = new Date('2026-11-16T02:00:00.000Z');

      await h.seedOffer(
        liveOfferSeed(OTHER, {
          source: 'optimise',
          tracking_hop_class: 'paused_interstitial',
          tracking_hop_probed_at: newer,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_7, {
          offer_id: 7,
          tracking_hop_class: 'other_class',
          tracking_hop_probed_at: newer,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_6, {
          offer_id: 6,
          tracking_hop_class: 'merchant',
          tracking_hop_probed_at: older,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_5, {
          offer_id: 5,
          tracking_hop_class: 'merchant',
          tracking_hop_probed_at: newer,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_4, {
          offer_id: 4,
          tracking_hop_probed_at: newer,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_3, {
          offer_id: 3,
          tracking_hop_class: 'unknown',
          tracking_hop_probed_at: newer,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          offer_id: 2,
          tracking_hop_class: 'identity_remap',
          tracking_hop_probed_at: newer,
        }),
      );
      await h.seedOffer(
        liveOfferSeed('aaaaaaaaaaaaaaaaaaaaaaa8', {
          offer_id: 1,
          tracking_hop_class: 'paused_interstitial',
          tracking_hop_probed_at: newer,
        }),
      );

      const all = await h.port().listHealthPage({ source: 'involve' }, 1, 20);
      expectPlainRow(all);
      expect(all.map((r) => r.offer_id)).toEqual([1, 2, 3, 4, 5, 6, 7]);

      const page1 = await h.port().listHealthPage({ source: 'involve' }, 1, 2);
      expectPlainRow(page1);
      expect(page1.map((r) => r.offer_id)).toEqual([1, 2]);

      const page2 = await h.port().listHealthPage({ source: 'involve' }, 2, 2);
      expectPlainRow(page2);
      expect(page2.map((r) => r.offer_id)).toEqual([3, 4]);
    });

    it('listHealthPage evaluates caller geo, market, hop_class, availability, search, and null source filters', async () => {
      if (h.supportsDuplicateOfferIdentity === false) return;
      for (const row of catalogFilterContractRows()) {
        await h.seedOffer(row);
      }

      const geoRows = await h
        .port()
        .listHealthPage(catalogGeoOnlyFilter, 1, 20);
      expectPlainRow(geoRows);
      expect(geoRows.map((r) => String(r._id)).sort()).toEqual(
        [
          OFFER_8,
          OFFER_15,
          OFFER_9,
          OFFER_10,
          OFFER_12,
          OFFER,
          OFFER_7,
          OFFER_11,
          OFFER_13,
          OFFER_14,
          OFFER_17,
          OFFER_18,
        ].sort(),
      );

      const fullRows = await h.port().listHealthPage(catalogFullFilter, 1, 20);
      expectPlainRow(fullRows);
      expect(fullRows.map((r) => String(r._id))).toEqual([
        OFFER,
        OFFER_7,
        OFFER_11,
        OFFER_13,
        OFFER_14,
        OFFER_17,
      ]);

      const searchNoMarketRows = await h
        .port()
        .listHealthPage(catalogSearchNoMarketFilter, 1, 20);
      expectPlainRow(searchNoMarketRows);
      expect(searchNoMarketRows.map((r) => String(r._id))).toEqual([
        OFFER_15,
        OFFER,
        OFFER_11,
        OFFER_18,
      ]);

      const numericSearchNoMarketRows = await h
        .port()
        .listHealthPage(catalogNumericSearchNoMarketFilter, 1, 20);
      expectPlainRow(numericSearchNoMarketRows);
      expect(numericSearchNoMarketRows.map((r) => String(r._id))).toEqual([
        OFFER_9,
        OFFER_15,
        OFFER_8,
        OFFER_10,
        OFFER,
        OFFER_7,
        OFFER_11,
        OFFER_13,
        OFFER_14,
        OFFER_17,
      ]);

      const searchOutsideMarketRows = await h
        .port()
        .listHealthPage(catalogSearchOutsideMarketFilter, 1, 20);
      expectPlainRow(searchOutsideMarketRows);
      expect(searchOutsideMarketRows.map((r) => String(r._id))).toEqual([
        OFFER_15,
        OFFER_11,
      ]);

      const fencedRows = await h
        .port()
        .listHealthPage(catalogFenceFilter, 1, 20);
      expect(fencedRows).toEqual([]);

      const fencedPromoRows = await h
        .port()
        .listHealthPage(catalogFencePromoSearchFilter, 1, 20);
      expect(fencedPromoRows).toEqual([]);

      const fencedNumericRows = await h
        .port()
        .listHealthPage(catalogFenceNumericSearchFilter, 1, 20);
      expect(fencedNumericRows).toEqual([]);

      const fencedNumericMarketRows = await h
        .port()
        .listHealthPage(catalogFenceNumericMarketSearchFilter, 1, 20);
      expect(fencedNumericMarketRows).toEqual([]);
    });

    it('countCatalogOffers and listHealthPage pin single-branch search precedence and regex-literal escaping', async () => {
      if (h.supportsDuplicateOfferIdentity === false) return;
      const t4 = new Date('2026-11-16T04:00:00.000Z');
      const t3 = new Date('2026-11-16T03:00:00.000Z');
      const t2 = new Date('2026-11-16T02:00:00.000Z');
      const t1 = new Date('2026-11-16T01:00:00.000Z');

      await h.seedOffer(
        liveOfferSeed(OTHER, {
          source: 'involve',
          is_global: false,
          countries_iso: ['VN'],
          offer_id: 911,
          offer_name: 'Solo a.b+c Name',
          tracking_hop_probed_at: t4,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_3, {
          source: 'involve',
          is_global: false,
          countries_iso: ['VN'],
          offer_id: 912,
          offer_name: 'Unmatched',
          offer_name_display: 'Solo a.b+c Display',
          tracking_hop_probed_at: t4,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_4, {
          source: 'involve',
          is_global: false,
          countries_iso: ['VN'],
          offer_id: 777,
          offer_name: 'Unmatched',
          tracking_hop_probed_at: t4,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_5, {
          source: 'involve',
          is_global: false,
          countries_iso: ['VN'],
          offer_id: 913,
          offer_name: 'Unmatched',
          provider_offer_id: 777,
          tracking_hop_probed_at: t4,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_6, {
          source: 'involve',
          is_global: true,
          countries_iso: ['TH'],
          offer_id: 914,
          offer_name: 'axbbc',
          offer_name_display: 'Unmatched',
          tracking_hop_probed_at: t4,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_11, {
          source: 'involve',
          is_global: true,
          countries_iso: ['TH'],
          offer_id: 919,
          offer_name: 'axbc',
          offer_name_display: 'Unmatched',
          tracking_hop_probed_at: t4,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_8, {
          source: 'involve',
          is_global: true,
          countries_iso: ['TH'],
          offer_id: 915,
          offer_name: 'Unmatched',
          offer_name_display: 'axbbc',
          tracking_hop_probed_at: t4,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_12, {
          source: 'involve',
          is_global: true,
          countries_iso: ['TH'],
          offer_id: 920,
          offer_name: 'Unmatched',
          offer_name_display: 'axbc',
          tracking_hop_probed_at: t4,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          source: 'involve',
          is_global: false,
          countries_iso: ['TH'],
          offer_id: 916,
          offer_name: 'Target a.b+c Name',
          tracking_hop_probed_at: t4,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_7, {
          source: 'involve',
          is_global: false,
          countries_iso: ['TH'],
          offer_id: 917,
          offer_name: 'Unmatched',
          offer_name_display: 'Target a.b+c Display',
          tracking_hop_probed_at: t3,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_9, {
          source: 'involve',
          is_global: false,
          countries_iso: ['TH'],
          offer_id: 777,
          offer_name: 'Unmatched',
          tracking_hop_probed_at: t2,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_10, {
          source: 'involve',
          is_global: false,
          countries_iso: ['TH'],
          offer_id: 918,
          offer_name: 'Unmatched',
          provider_offer_id: 777,
          tracking_hop_probed_at: t1,
        }),
      );

      const escapedSearchFilter: Record<string, unknown> = {
        ...catalogGeoOnlyFilter,
        $or: [
          { offer_name: { $regex: 'a\\.b\\+c', $options: 'i' } },
          { offer_name_display: { $regex: 'a\\.b\\+c', $options: 'i' } },
        ],
      };
      await expect(
        h.port().countCatalogOffers(escapedSearchFilter),
      ).resolves.toBe(2);
      const escapedList = await h
        .port()
        .listHealthPage(escapedSearchFilter, 1, 20);
      expectPlainRow(escapedList);
      expect(escapedList.map((r) => String(r._id))).toEqual([OFFER, OFFER_7]);

      await expect(
        h.port().countCatalogOffers(catalogNumericSearchNoMarketFilter),
      ).resolves.toBe(2);
      const numericList = await h
        .port()
        .listHealthPage(catalogNumericSearchNoMarketFilter, 1, 20);
      expectPlainRow(numericList);
      expect(numericList.map((r) => String(r._id))).toEqual([
        OFFER_9,
        OFFER_10,
      ]);
    });

    it('groupHopClassCounts filters decoys and groups by tracking_hop_class', async () => {
      await h.seedOffer(
        liveOfferSeed(OTHER, {
          source: 'optimise',
          tracking_hop_class: 'merchant',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          source: 'involve',
          tracking_hop_class: 'merchant',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_3, {
          source: 'involve',
          tracking_hop_class: 'merchant',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_4, {
          source: 'involve',
          tracking_hop_class: 'paused_interstitial',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_5, {
          source: 'involve',
        }),
      );

      const grouped = await h.port().groupHopClassCounts({ source: 'involve' });
      expectPlainRow(grouped);
      const byClass = new Map(grouped.map((g) => [g._id ?? null, g.count]));
      expect(byClass.get('merchant')).toBe(2);
      expect(byClass.get('paused_interstitial')).toBe(1);
      expect(byClass.get(null)).toBe(1);
      expect(grouped).toHaveLength(3);
    });

    it('groupHopClassCounts evaluates summary catalogFilter with missing source/disabled/status, source null, geo, market, search, and fence', async () => {
      if (h.supportsDuplicateOfferIdentity === false) return;
      await h.seedOffer(
        liveOfferSeed(OTHER, {
          source: 'manual',
          is_global: true,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          offer_id: 777,
          offer_name: 'Promo 777 Manual',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_3, {
          source: 'involve',
          disabled: true,
          is_global: true,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          offer_id: 777,
          offer_name: 'Promo 777 Disabled',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_4, {
          source: 'involve',
          status: 'pending_review',
          is_global: true,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          offer_id: 777,
          offer_name: 'Promo 777 Pending',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_5, {
          source: 'involve',
          status: 'rejected',
          is_global: true,
          countries_iso: ['TH'],
          tracking_hop_class: 'merchant',
          offer_id: 777,
          offer_name: 'Promo 777 Rejected',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_6, {
          source: 'involve',
          tracking_hop_class: 'paused_interstitial',
          offer_id: 777,
          offer_name: 'Promo 777 MissingGeo',
          offer_name_display: 'Promo Display 777',
          provider_offer_id: 777,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_12, {
          source: 'involve',
          is_global: false,
          countries_iso: ['VN'],
          tracking_hop_class: 'merchant',
          offer_id: 777,
          offer_name: 'Promo 777 VN',
          offer_name_display: 'Promo Display 777 VN',
          provider_offer_id: 777,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_8, {
          source: 'involve',
          is_global: true,
          tracking_hop_class: 'identity_remap',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_13, {
          source: 'involve',
          is_global: true,
          countries_iso: ['VN'],
          tracking_hop_class: 'identity_remap',
          offer_id: 915,
          offer_name: 'Promo 777 GlobalVN',
        }),
      );
      await h.seedOffer(
        omitFields(
          liveOfferSeed(OFFER, {
            is_global: true,
            countries_iso: ['TH'],
            tracking_hop_class: 'merchant',
            offer_name: 'Promo 777 Deal',
          }),
          ['source', 'disabled', 'status'],
        ),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_11, {
          source: 'impact',
          is_global: false,
          countries_iso: ['INTERNATIONAL'],
          tracking_hop_class: 'merchant',
          offer_name: 'Beta Brand',
          offer_name_display: 'Promo Display 777',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_7, {
          source: null,
          is_global: false,
          countries_iso: ['TH'],
          tracking_hop_class: 'paused_interstitial',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_9, {
          source: 'accesstrade',
          is_global: false,
          countries_iso: ['INTERNATIONAL'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_10, {
          source: 'optimise',
          is_global: false,
          countries_iso: ['GLOBAL'],
          tracking_hop_class: 'unknown',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_14, {
          source: 'involve',
          is_global: false,
          countries_iso: ['VN', 'TH'],
          tracking_hop_class: 'unknown',
        }),
      );

      const geoGrouped = await h
        .port()
        .groupHopClassCounts(catalogGeoOnlyFilter);
      expectPlainRow(geoGrouped);
      const byGeoClass = new Map(
        geoGrouped.map((g) => [g._id ?? null, g.count]),
      );
      expect(byGeoClass.get('merchant')).toBe(2);
      expect(byGeoClass.get('paused_interstitial')).toBe(1);
      expect(byGeoClass.get('identity_remap')).toBe(2);
      expect(byGeoClass.get('unknown')).toBe(2);
      expect(byGeoClass.get(null)).toBe(1);
      expect(geoGrouped).toHaveLength(5);

      const marketGrouped = await h.port().groupHopClassCounts({
        ...catalogGeoOnlyFilter,
        countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] },
      });
      expectPlainRow(marketGrouped);
      const byMarketClass = new Map(
        marketGrouped.map((g) => [g._id ?? null, g.count]),
      );
      expect(byMarketClass.get('merchant')).toBe(2);
      expect(byMarketClass.get('paused_interstitial')).toBe(1);
      expect(byMarketClass.get('identity_remap')).toBeUndefined();
      expect(byMarketClass.get('unknown')).toBe(2);
      expect(byMarketClass.get(null)).toBe(1);
      expect(marketGrouped).toHaveLength(4);

      const searchNoMarketGrouped = await h
        .port()
        .groupHopClassCounts(catalogSearchNoMarketFilter);
      expectPlainRow(searchNoMarketGrouped);
      const bySearchNoMarketClass = new Map(
        searchNoMarketGrouped.map((g) => [g._id ?? null, g.count]),
      );
      expect(bySearchNoMarketClass.get('merchant')).toBe(2);
      expect(bySearchNoMarketClass.get('identity_remap')).toBe(1);
      expect(searchNoMarketGrouped).toHaveLength(2);

      const searchOutsideMarketGrouped = await h
        .port()
        .groupHopClassCounts(catalogSearchOutsideMarketFilter);
      expectPlainRow(searchOutsideMarketGrouped);
      const bySearchOutsideMarketClass = new Map(
        searchOutsideMarketGrouped.map((g) => [g._id ?? null, g.count]),
      );
      expect(bySearchOutsideMarketClass.get('merchant')).toBe(1);
      expect(bySearchOutsideMarketClass.get('identity_remap')).toBe(1);
      expect(searchOutsideMarketGrouped).toHaveLength(2);

      const fencedGrouped = await h
        .port()
        .groupHopClassCounts(catalogFenceFilter);
      expect(fencedGrouped).toEqual([]);
    });

    it('patchOfferById changes only the named row when a decoy is stored first', async () => {
      await h.seedOffer({
        _id: new Types.ObjectId(OTHER),
        ...(h.supportsDuplicateOfferIdentity === false
          ? { offer_id: 901 }
          : {}),
        partner_availability: 'unknown',
      });
      await h.seedOffer({
        _id: new Types.ObjectId(OFFER),
        ...(h.supportsDuplicateOfferIdentity === false
          ? { offer_id: 902 }
          : {}),
        partner_availability: 'unknown',
      });
      await h.port().patchOfferById(new Types.ObjectId(OFFER), {
        partner_availability: 'available',
      });
      const rows = await h.offers();
      const touched = rows.find((r) => String(r._id) === OFFER);
      const other = rows.find((r) => String(r._id) === OTHER);
      expect(touched?.partner_availability).toBe('available');
      expect(other?.partner_availability).toBe('unknown');
    });

    it('offerUpdateOne writes only the matching row and counts matched even when unmodified', async () => {
      await h.seedOffer(
        liveOfferSeed(OTHER, {
          partner_availability: 'unknown',
          tracking_hop_status: 200,
          updatedAt: NOW,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          partner_availability: 'unknown',
          tracking_hop_status: 200,
          updatedAt: NOW,
        }),
      );

      const idempotent = await withFakeDateAt(NOW, () =>
        h
          .port()
          .offerUpdateOne(
            { _id: new Types.ObjectId(OFFER) },
            { $set: { tracking_hop_status: 200 } },
          ),
      );
      expect(idempotent.matchedCount ?? idempotent.n ?? 0).toBe(1);

      const updated = await h
        .port()
        .offerUpdateOne(
          { _id: new Types.ObjectId(OFFER) },
          { $set: { partner_availability: 'available' } },
        );
      expect(updated.matchedCount ?? updated.n ?? 0).toBe(1);

      const missed = await h
        .port()
        .offerUpdateOne(
          { _id: new Types.ObjectId(OFFER_3) },
          { $set: { partner_availability: 'available' } },
        );
      expect(missed.matchedCount ?? missed.n ?? 0).toBe(0);

      const rows = await h.offers();
      expect(
        rows.find((r) => String(r._id) === OFFER)?.partner_availability,
      ).toBe('available');
      expect(
        rows.find((r) => String(r._id) === OTHER)?.partner_availability,
      ).toBe('unknown');
    });

    it('findOffersForProbe evaluates filter predicates, $in, $or, $type, projects selected fields, and returns plain rows', async () => {
      await h.seedOffer(
        liveOfferSeed(OTHER, {
          source: 'optimise',
          tracking_link: 'https://decoy-source.test',
          is_global: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_3, {
          source: 'involve',
          tracking_link: null,
          is_global: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_4, {
          source: 'involve',
          tracking_link: 'https://decoy-disabled.test',
          disabled: true,
          is_global: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_5, {
          source: 'involve',
          tracking_link: 'https://decoy-rejected.test',
          status: 'rejected',
          is_global: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_8, {
          source: 'involve',
          tracking_link: 'https://decoy-pending.test',
          status: 'pending_review',
          is_global: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_6, {
          source: 'involve',
          tracking_link: 'https://decoy-geo.test',
          is_global: false,
          countries_iso: ['MY'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_12, {
          source: 'involve',
          offer_id: 16,
          tracking_link: 'https://decoy-no-geo.test',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_13, {
          source: 'involve',
          offer_id: 17,
          is_global: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_14, {
          source: 'involve',
          tracking_link: 'https://decoy-vn.test',
          is_global: false,
          countries_iso: ['VN'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_15, {
          source: 'optimise',
          tracking_link: 'https://decoy-src-th.test',
          is_global: false,
          countries_iso: ['TH'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_16, {
          source: 'involve',
          disabled: true,
          tracking_link: 'https://decoy-dis-th.test',
          is_global: false,
          countries_iso: ['TH'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_17, {
          source: 'involve',
          status: 'rejected',
          tracking_link: 'https://decoy-rej-th.test',
          is_global: false,
          countries_iso: ['TH'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_18, {
          source: 'involve',
          tracking_link: null,
          is_global: false,
          countries_iso: ['TH'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          source: 'involve',
          offer_id: 11,
          offer_name: 'TargetInvolve',
          tracking_link: 'https://target-involve.test',
          is_global: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_7, {
          source: null,
          offer_id: 12,
          offer_name: 'TargetNullSource',
          tracking_link: 'https://target-null.test',
          is_global: false,
          countries_iso: ['TH'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_9, {
          source: 'involve',
          offer_id: 13,
          offer_name: 'TargetInternational',
          tracking_link: 'https://target-international.test',
          is_global: false,
          countries_iso: ['INTERNATIONAL'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_10, {
          source: 'involve',
          offer_id: 14,
          offer_name: 'TargetGlobal',
          tracking_link: 'https://target-global.test',
          is_global: false,
          countries_iso: ['GLOBAL'],
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_19, {
          source: 'involve',
          offer_id: 18,
          offer_name: 'TargetMultiIso',
          tracking_link: 'https://target-multi-iso.test',
          is_global: false,
          countries_iso: ['VN', 'TH'],
        }),
      );
      await h.seedOffer(
        omitFields(
          liveOfferSeed(OFFER_11, {
            offer_id: 15,
            offer_name: 'TargetLegacyMissingFields',
            tracking_link: 'https://target-legacy.test',
            is_global: true,
          }),
          [
            'source',
            'status',
            'disabled',
            'partner_availability',
            'cashback_allowed',
          ],
        ),
      );

      const rows = await h.port().findOffersForProbe(
        {
          source: { $in: ['involve', null] },
          disabled: { $ne: true },
          status: { $nin: ['pending_review', 'rejected'] },
          tracking_link: { $type: 'string' },
          $or: [
            { is_global: true },
            { countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] } },
          ],
        },
        '_id source offer_id tracking_link',
      );
      expectPlainRow(rows);
      expect(rows).toHaveLength(6);
      const ids = rows.map((r) => String(r._id)).sort();
      expect(ids).toEqual(
        [OFFER, OFFER_7, OFFER_9, OFFER_10, OFFER_11, OFFER_19].sort(),
      );
      for (const row of rows) {
        expect(row.offer_name).toBeUndefined();
        expect(typeof row.tracking_link).toBe('string');
      }

      const catalogProbeFenced = await h.port().findOffersForProbe(
        {
          source: {
            $in: ['involve', 'accesstrade', 'optimise', 'impact', null],
          },
          tracking_link: { $type: 'string' },
          _id: { $in: [] },
        },
        '_id source offer_id tracking_link',
      );
      expect(catalogProbeFenced).toEqual([]);

      const relinkScanFenced = await h.port().findOffersForProbe(
        {
          source: { $in: ['involve', null] },
          disabled: { $ne: true },
          status: { $nin: ['pending_review', 'rejected'] },
          tracking_link: { $type: 'string' },
          _id: { $in: [] },
        },
        '_id source offer_id tracking_link',
      );
      expect(relinkScanFenced).toEqual([]);

      await h.reset();
      await h.seedOffer(
        liveOfferSeed(OTHER, {
          source: 'manual',
          tracking_link: 'https://decoy-manual.test',
        }),
      );
      await h.seedOffer(liveOfferSeed(OFFER_3, { source: 'involve' }));
      await h.seedOffer(
        liveOfferSeed(OFFER_4, {
          source: 'involve',
          tracking_link: 'https://decoy-disabled.test',
          disabled: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_5, {
          source: 'involve',
          tracking_link: 'https://decoy-pending.test',
          status: 'pending_review',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_8, {
          source: 'involve',
          tracking_link: 'https://decoy-rejected.test',
          status: 'rejected',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_6, {
          source: 'involve',
          tracking_link: 'https://decoy-unavailable.test',
          partner_availability: 'unavailable',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_9, {
          source: 'involve',
          tracking_link: 'https://decoy-no-cashback.test',
          cashback_allowed: false,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          source: 'accesstrade',
          offer_id: 21,
          tracking_link: 'https://target-at.test',
          cashback_allowed: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_7, {
          source: null,
          offer_id: 22,
          tracking_link: 'https://target-null-source.test',
          cashback_allowed: null,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_10, {
          source: 'optimise',
          offer_id: 24,
          tracking_link: 'https://target-optimise.test',
          cashback_allowed: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_12, {
          source: 'impact',
          offer_id: 25,
          tracking_link: 'https://target-impact.test',
          cashback_allowed: true,
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER_13, {
          source: 'involve',
          offer_id: 26,
          tracking_link: 'https://target-involve-active.test',
          cashback_allowed: true,
        }),
      );
      await h.seedOffer(
        omitFields(
          liveOfferSeed(OFFER_11, {
            offer_id: 23,
            tracking_link: 'https://target-legacy-active.test',
          }),
          [
            'source',
            'status',
            'disabled',
            'partner_availability',
            'cashback_allowed',
          ],
        ),
      );

      const activeRows = await h.port().findOffersForProbe(
        {
          source: {
            $in: ['involve', 'accesstrade', 'optimise', 'impact', null],
          },
          tracking_link: { $type: 'string' },
          disabled: { $ne: true },
          status: { $nin: ['pending_review', 'rejected'] },
          partner_availability: { $ne: 'unavailable' },
          cashback_allowed: { $ne: false },
        },
        '_id source offer_id tracking_link',
      );
      expectPlainRow(activeRows);
      expect(activeRows).toHaveLength(6);
      expect(activeRows.map((r) => String(r._id)).sort()).toEqual(
        [OFFER, OFFER_7, OFFER_10, OFFER_11, OFFER_12, OFFER_13].sort(),
      );
    });

    it('createQueuedRun stores a queued job and rejects an in-flight duplicate with TrackingLivenessInflightJobError', async () => {
      const created = await h.port().createQueuedRun({
        kind: 'catalog_probe',
        status: 'queued',
        total: 0,
        completed: 0,
        counts: {},
        error_code: null,
        started_at: null,
        finished_at: null,
        progressed_at: NOW,
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'ops',
        country_set: 'all',
      });
      expectPlainRow(created);
      const runs = await h.runs();
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        kind: 'catalog_probe',
        status: 'queued',
      });

      await expect(
        h.port().createQueuedRun({
          kind: 'catalog_probe',
          status: 'queued',
          total: 0,
          completed: 0,
          counts: {},
          error_code: null,
          started_at: null,
          finished_at: null,
          progressed_at: NOW,
          actor_type: 'admin',
          actor_id: 'admin-2',
          actor_label: 'ops2',
          country_set: 'all',
        }),
      ).rejects.toBeInstanceOf(TrackingLivenessInflightJobError);
    });

    it('claimNextQueuedRun ignores non-queued decoys, takes the oldest queued job, returns updated plain row', async () => {
      await h.seedRun(
        runSeed(OTHER_RUN, {
          kind: 'catalog_sync',
          status: 'running',
          createdAt: new Date('2026-11-15T00:00:00.000Z'),
        }),
      );
      await h.seedRun(
        runSeed(RUN_3, {
          kind: 'catalog_probe',
          status: 'succeeded',
          createdAt: new Date('2026-11-15T01:00:00.000Z'),
        }),
      );
      await expect(h.port().claimNextQueuedRun(NOW)).resolves.toBeNull();

      const staleProgressedAt = new Date('2026-11-16T00:00:00.000Z');
      await h.seedRun(
        runSeed(RUN_4, {
          kind: 'relink_scan',
          status: 'queued',
          actor_label: 'newer',
          progressed_at: staleProgressedAt,
          createdAt: new Date('2026-11-16T02:00:00.000Z'),
        }),
      );
      await h.seedRun(
        runSeed(RUN, {
          kind: 'catalog_probe',
          status: 'queued',
          actor_label: 'oldest',
          progressed_at: staleProgressedAt,
          createdAt: new Date('2026-11-16T01:00:00.000Z'),
        }),
      );

      const claimed = await h.port().claimNextQueuedRun(NOW);
      expect(claimed).not.toBeNull();
      expectPlainRow(claimed);
      expect(String(claimed?._id)).toBe(RUN);
      expect(claimed?.status).toBe('running');
      expect(new Date(String(claimed?.started_at)).getTime()).toBe(
        NOW.getTime(),
      );
      expect(new Date(String(claimed?.progressed_at)).getTime()).toBe(
        NOW.getTime(),
      );

      const runs = await h.runs();
      const storedClaimed = runs.find((r) => String(r._id) === RUN);
      expect(storedClaimed?.status).toBe('running');
      expect(new Date(String(storedClaimed?.progressed_at)).getTime()).toBe(
        NOW.getTime(),
      );
      expect(runs.find((r) => String(r._id) === RUN_4)?.status).toBe('queued');
      expect(runs.find((r) => String(r._id) === OTHER_RUN)?.status).toBe(
        'running',
      );
      expect(runs.find((r) => String(r._id) === RUN_3)?.status).toBe(
        'succeeded',
      );
    });

    it('patchRunById updates only the named run when a decoy is stored first', async () => {
      await h.seedRun(
        runSeed(OTHER_RUN, {
          kind: 'relink_scan',
          status: 'running',
          error_code: null,
        }),
      );
      await h.seedRun(
        runSeed(RUN, {
          kind: 'catalog_probe',
          status: 'running',
          error_code: null,
        }),
      );

      await h.port().patchRunById(new Types.ObjectId(RUN), {
        status: 'failed',
        error_code: 'PATCHED',
      });

      const runs = await h.runs();
      const target = runs.find((r) => String(r._id) === RUN);
      const decoy = runs.find((r) => String(r._id) === OTHER_RUN);
      expect(target).toMatchObject({ status: 'failed', error_code: 'PATCHED' });
      expect(decoy).toMatchObject({ status: 'running', error_code: null });
    });

    it('findInflightRun matches queued and running for the named kind while skipping decoys stored first', async () => {
      await h.seedRun(
        runSeed(OTHER_RUN, { kind: 'catalog_probe', status: 'succeeded' }),
      );
      await h.seedRun(
        runSeed(RUN_3, { kind: 'catalog_probe', status: 'failed' }),
      );
      await h.seedRun(
        runSeed(RUN_4, { kind: 'relink_scan', status: 'queued' }),
      );
      await expect(
        h.port().findInflightRun('catalog_probe'),
      ).resolves.toBeNull();

      await h.seedRun(
        runSeed(RUN, { kind: 'catalog_probe', status: 'queued' }),
      );
      const queuedHit = await h.port().findInflightRun('catalog_probe');
      expectPlainRow(queuedHit);
      expect(String(queuedHit?._id)).toBe(RUN);

      await h.reset();
      await h.seedRun(
        runSeed(OTHER_RUN, { kind: 'catalog_probe', status: 'succeeded' }),
      );
      await h.seedRun(
        runSeed(RUN_4, { kind: 'relink_scan', status: 'running' }),
      );
      await h.seedRun(
        runSeed(RUN, { kind: 'catalog_probe', status: 'running' }),
      );
      const runningHit = await h.port().findInflightRun('catalog_probe');
      expectPlainRow(runningHit);
      expect(String(runningHit?._id)).toBe(RUN);
    });

    it('reapStaleRuns updates only matching stale runs and leaves decoys stored first untouched', async () => {
      const cutoff = new Date('2026-11-17T04:40:00.000Z');
      const staleAt = new Date('2026-11-17T04:00:00.000Z');
      const freshAt = new Date('2026-11-17T04:50:00.000Z');

      await h.seedRun(
        runSeed(OTHER_RUN, {
          kind: 'catalog_probe',
          status: 'succeeded',
          started_at: staleAt,
        }),
      );
      await h.seedRun(
        runSeed(RUN_3, {
          kind: 'relink_scan',
          status: 'running',
          started_at: staleAt,
        }),
      );
      await h.seedRun(
        runSeed(RUN_4, {
          kind: 'catalog_sync',
          status: 'running',
          started_at: freshAt,
        }),
      );
      await h.seedRun(
        runSeed(RUN, {
          kind: 'catalog_probe',
          status: 'running',
          started_at: staleAt,
          progressed_at: staleAt,
        }),
      );

      await h.port().reapStaleRuns(
        {
          status: 'running',
          started_at: { $lt: cutoff },
          kind: 'catalog_probe',
        },
        {
          status: 'failed',
          error_code: 'JOB_STALE',
          finished_at: NOW,
          progressed_at: NOW,
        },
      );

      const phase1 = await h.runs();
      expect(phase1.find((r) => String(r._id) === OTHER_RUN)?.status).toBe(
        'succeeded',
      );
      expect(phase1.find((r) => String(r._id) === RUN_3)?.status).toBe(
        'running',
      );
      expect(phase1.find((r) => String(r._id) === RUN_4)?.status).toBe(
        'running',
      );
      const phase1Reaped = phase1.find((r) => String(r._id) === RUN);
      expect(phase1Reaped).toMatchObject({
        status: 'failed',
        error_code: 'JOB_STALE',
      });
      expect(new Date(String(phase1Reaped?.progressed_at)).getTime()).toBe(
        NOW.getTime(),
      );

      await h.reset();
      await h.seedRun(
        runSeed(OTHER_RUN, {
          kind: 'catalog_probe',
          status: 'queued',
          started_at: staleAt,
        }),
      );
      await h.seedRun(
        runSeed(RUN_3, {
          kind: 'relink_scan',
          status: 'running',
          started_at: freshAt,
        }),
      );
      await h.seedRun(
        runSeed(RUN_5, {
          kind: 'catalog_sync',
          status: 'running',
          started_at: staleAt,
          progressed_at: staleAt,
        }),
      );

      await h.port().reapStaleRuns(
        {
          status: 'running',
          started_at: { $lt: cutoff },
        },
        {
          status: 'failed',
          error_code: 'JOB_STALE',
          finished_at: NOW,
          progressed_at: NOW,
        },
      );

      const phase2 = await h.runs();
      expect(phase2.find((r) => String(r._id) === OTHER_RUN)?.status).toBe(
        'queued',
      );
      expect(phase2.find((r) => String(r._id) === RUN_3)).toMatchObject({
        status: 'running',
        error_code: null,
        finished_at: null,
      });
      const reaped = phase2.find((r) => String(r._id) === RUN_5);
      expect(reaped).toMatchObject({
        status: 'failed',
        error_code: 'JOB_STALE',
      });
      expect(new Date(String(reaped?.finished_at)).getTime()).toBe(
        NOW.getTime(),
      );
      expect(new Date(String(reaped?.progressed_at)).getTime()).toBe(
        NOW.getTime(),
      );

      await h.reset();
      await h.seedRun(
        runSeed(OTHER_RUN, {
          kind: 'catalog_probe',
          status: 'succeeded',
          started_at: staleAt,
        }),
      );
      await h.seedRun(
        runSeed(RUN_3, {
          kind: 'relink_scan',
          status: 'running',
          started_at: freshAt,
        }),
      );
      await h.seedRun(
        runSeed(RUN, {
          kind: 'catalog_probe',
          status: 'running',
          started_at: staleAt,
          progressed_at: staleAt,
        }),
      );
      await h.seedRun(
        runSeed(RUN_5, {
          kind: 'catalog_sync',
          status: 'running',
          started_at: staleAt,
          progressed_at: staleAt,
        }),
      );

      await h.port().reapStaleRuns(
        {
          status: 'running',
          started_at: { $lt: cutoff },
        },
        {
          status: 'failed',
          error_code: 'JOB_STALE',
          finished_at: NOW,
          progressed_at: NOW,
        },
      );

      const phase3 = await h.runs();
      expect(phase3.find((r) => String(r._id) === OTHER_RUN)?.status).toBe(
        'succeeded',
      );
      expect(phase3.find((r) => String(r._id) === RUN_3)).toMatchObject({
        status: 'running',
        error_code: null,
        finished_at: null,
      });
      for (const staleId of [RUN, RUN_5]) {
        const reapedRow = phase3.find((r) => String(r._id) === staleId);
        expect(reapedRow).toMatchObject({
          status: 'failed',
          error_code: 'JOB_STALE',
        });
        expect(new Date(String(reapedRow?.finished_at)).getTime()).toBe(
          NOW.getTime(),
        );
        expect(new Date(String(reapedRow?.progressed_at)).getTime()).toBe(
          NOW.getTime(),
        );
      }
    });

    it('findLastSucceededCatalogProbe filters kind + status, returns latest finished_at as plain projected row', async () => {
      const older = new Date('2026-11-16T01:00:00.000Z');
      const latest = new Date('2026-11-16T02:00:00.000Z');
      const decoyNewer = new Date('2026-11-16T03:00:00.000Z');

      await h.seedRun(
        runSeed(OTHER_RUN, {
          kind: 'relink_scan',
          status: 'succeeded',
          finished_at: decoyNewer,
        }),
      );
      await h.seedRun(
        runSeed(RUN_3, {
          kind: 'catalog_probe',
          status: 'failed',
          finished_at: decoyNewer,
        }),
      );
      await h.seedRun(
        runSeed(RUN_4, {
          kind: 'catalog_probe',
          status: 'running',
          finished_at: decoyNewer,
        }),
      );
      await expect(
        h.port().findLastSucceededCatalogProbe(),
      ).resolves.toBeNull();

      await h.seedRun(
        runSeed(RUN_5, {
          kind: 'catalog_probe',
          status: 'succeeded',
          finished_at: older,
        }),
      );
      await h.seedRun(
        runSeed(RUN, {
          kind: 'catalog_probe',
          status: 'succeeded',
          finished_at: latest,
        }),
      );

      const probe = await h.port().findLastSucceededCatalogProbe();
      expect(probe).not.toBeNull();
      expectPlainRow(probe);
      expect(String(probe?._id)).toBe(RUN);
      expect(new Date(String(probe?.finished_at)).getTime()).toBe(
        latest.getTime(),
      );
      expect(probe?.kind).toBeUndefined();
      expect(probe?.status).toBeUndefined();
    });

    it('persistHopFieldsOnly writes hop fields only on the named offer when a decoy is stored first', async () => {
      await h.seedOffer({
        _id: new Types.ObjectId(OTHER),
        ...(h.supportsDuplicateOfferIdentity === false
          ? { offer_id: 901 }
          : {}),
        partner_availability: 'available',
        tracking_hop_class: 'merchant',
      });
      await h.seedOffer({
        _id: new Types.ObjectId(OFFER),
        ...(h.supportsDuplicateOfferIdentity === false
          ? { offer_id: 902 }
          : {}),
        partner_availability: 'available',
        tracking_hop_class: 'merchant',
      });
      await h.port().persistHopFieldsOnly(new Types.ObjectId(OFFER), {
        tracking_hop_class: 'unknown',
        tracking_hop_status: 200,
      });
      const rows = await h.offers();
      expect(rows.find((r) => String(r._id) === OFFER)).toMatchObject({
        tracking_hop_class: 'unknown',
        tracking_hop_status: 200,
        partner_availability: 'available',
      });
      expect(rows.find((r) => String(r._id) === OTHER)).toMatchObject({
        tracking_hop_class: 'merchant',
        partner_availability: 'available',
      });
    });

    const pausedHopHideSet = (at: Date): Record<string, unknown> => ({
      partner_availability: 'unavailable',
      partner_last_synced_at: at,
      partner_last_sync_state: 'succeeded',
      partner_last_sync_error: null,
      tracking_hop_class: 'paused_interstitial',
      tracking_liveness_applied_by_type: 'admin',
      tracking_liveness_applied_by_id: 'admin-1',
      tracking_liveness_applied_by_label: 'ops',
      tracking_liveness_applied_at: at,
    });

    const expectAllWritten = (
      row: Record<string, unknown> | undefined,
      expected: Record<string, unknown>,
    ): void => {
      expect(row).toBeDefined();
      for (const [key, value] of Object.entries(expected)) {
        if (value instanceof Date) {
          expect(new Date(String(row?.[key])).getTime()).toBe(value.getTime());
        } else {
          expect(row?.[key]).toEqual(value);
        }
      }
    };

    it('tryHideLiveOnPausedHop hides only a customer-live named row and respects all guards', async () => {
      const hideSet = pausedHopHideSet(NOW);
      const partnerHidden = {
        partner_hidden_reason: 'link_paused',
        partner_hidden_at: NOW,
        partner_hidden_by_type: 'admin',
        partner_hidden_by_id: 'admin-1',
        partner_hidden_by_label: 'ops',
        partner_hidden_was_live: true,
      };

      await h.seedOffer(liveOfferSeed(OTHER));
      await h.seedOffer(liveOfferSeed(OFFER));
      const result: OfferUpdateResult = await h
        .port()
        .tryHideLiveOnPausedHop(
          new Types.ObjectId(OFFER),
          hideSet,
          partnerHidden,
        );
      expect((result.matchedCount ?? result.n ?? 0) > 0).toBe(true);
      const rows = await h.offers();
      const hidden = rows.find((r) => String(r._id) === OFFER);
      expectAllWritten(hidden, hideSet);
      expectAllWritten(hidden, partnerHidden);
      const decoy = rows.find((r) => String(r._id) === OTHER);
      expect(decoy?.partner_availability).toBe('available');
      expect(decoy?.partner_hidden_reason).toBeUndefined();
      expect(decoy?.tracking_hop_class).toBeUndefined();

      await h.reset();
      await h.seedOffer(liveOfferSeed(OTHER));
      await h.seedOffer(
        omitFields(liveOfferSeed(OFFER), [
          'status',
          'disabled',
          'partner_availability',
          'cashback_allowed',
          'tracking_liveness_skip_auto_hide',
        ]),
      );
      const legacyResult: OfferUpdateResult = await h
        .port()
        .tryHideLiveOnPausedHop(
          new Types.ObjectId(OFFER),
          hideSet,
          partnerHidden,
        );
      expect(legacyResult.matchedCount).toBe(1);
      const legacyRows = await h.offers();
      const legacyHidden = legacyRows.find((r) => String(r._id) === OFFER);
      expectAllWritten(legacyHidden, hideSet);
      expectAllWritten(legacyHidden, partnerHidden);
      const legacyDecoy = legacyRows.find((r) => String(r._id) === OTHER);
      expect(legacyDecoy?.partner_availability).toBe('available');
      expect(legacyDecoy?.partner_hidden_reason).toBeUndefined();
      expect(legacyDecoy?.tracking_hop_class).toBeUndefined();

      const blockedCases: Array<[string, Record<string, unknown>]> = [
        ['skip_auto_hide', { tracking_liveness_skip_auto_hide: true }],
        ['disabled', { disabled: true }],
        ['pending_review', { status: 'pending_review' }],
        ['rejected', { status: 'rejected' }],
        ['already unavailable', { partner_availability: 'unavailable' }],
        ['cashback_allowed false', { cashback_allowed: false }],
      ];
      for (const [_label, override] of blockedCases) {
        await h.reset();
        await h.seedOffer(liveOfferSeed(OTHER));
        await h.seedOffer(liveOfferSeed(OFFER, override));
        const res = await h
          .port()
          .tryHideLiveOnPausedHop(
            new Types.ObjectId(OFFER),
            hideSet,
            partnerHidden,
          );
        expect(res.matchedCount ?? res.n ?? 0).toBe(0);
        const current = await h.offers();
        expect(
          current.find((r) => String(r._id) === OFFER)?.tracking_hop_class,
        ).toBeUndefined();
        expect(
          current.find((r) => String(r._id) === OFFER)?.partner_hidden_reason,
        ).toBeUndefined();
        expect(
          current.find((r) => String(r._id) === OTHER)?.partner_availability,
        ).toBe('available');
      }
    });

    it('tryHideNotYetUnavailableOnPausedHop hides only when not unavailable and skip_auto_hide is not true', async () => {
      const hideSet = pausedHopHideSet(NOW);
      const partnerHidden = {
        partner_hidden_reason: 'link_paused',
        partner_hidden_at: NOW,
        partner_hidden_by_type: 'admin',
        partner_hidden_by_id: 'admin-1',
        partner_hidden_by_label: 'ops',
        partner_hidden_was_live: false,
      };

      await h.seedOffer(
        liveOfferSeed(OTHER, { partner_availability: 'available' }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          disabled: true,
          partner_availability: 'unknown',
        }),
      );
      const res = await h
        .port()
        .tryHideNotYetUnavailableOnPausedHop(
          new Types.ObjectId(OFFER),
          hideSet,
          partnerHidden,
        );
      expect(res.matchedCount ?? res.n ?? 0).toBe(1);
      const rows = await h.offers();
      const hidden = rows.find((r) => String(r._id) === OFFER);
      expectAllWritten(hidden, hideSet);
      expectAllWritten(hidden, partnerHidden);
      const decoy = rows.find((r) => String(r._id) === OTHER);
      expect(decoy?.partner_availability).toBe('available');
      expect(decoy?.partner_hidden_reason).toBeUndefined();
      expect(decoy?.tracking_hop_class).toBeUndefined();

      await h.reset();
      await h.seedOffer(
        liveOfferSeed(OTHER, { partner_availability: 'available' }),
      );
      await h.seedOffer(
        omitFields(liveOfferSeed(OFFER, { disabled: true }), [
          'partner_availability',
          'tracking_liveness_skip_auto_hide',
        ]),
      );
      const missingAvailabilityRes = await h
        .port()
        .tryHideNotYetUnavailableOnPausedHop(
          new Types.ObjectId(OFFER),
          hideSet,
          partnerHidden,
        );
      expect(missingAvailabilityRes.matchedCount).toBe(1);
      const missingRows = await h.offers();
      const missingHidden = missingRows.find((r) => String(r._id) === OFFER);
      expectAllWritten(missingHidden, hideSet);
      expectAllWritten(missingHidden, partnerHidden);
      const missingDecoy = missingRows.find((r) => String(r._id) === OTHER);
      expect(missingDecoy?.partner_availability).toBe('available');
      expect(missingDecoy?.partner_hidden_reason).toBeUndefined();
      expect(missingDecoy?.tracking_hop_class).toBeUndefined();

      for (const override of [
        { partner_availability: 'unavailable' },
        {
          tracking_liveness_skip_auto_hide: true,
          partner_availability: 'unknown',
        },
      ]) {
        await h.reset();
        await h.seedOffer(liveOfferSeed(OTHER));
        await h.seedOffer(liveOfferSeed(OFFER, override));
        const blocked = await h
          .port()
          .tryHideNotYetUnavailableOnPausedHop(
            new Types.ObjectId(OFFER),
            hideSet,
            partnerHidden,
          );
        expect(blocked.matchedCount ?? blocked.n ?? 0).toBe(0);
        const current = await h.offers();
        expect(
          current.find((r) => String(r._id) === OFFER)?.tracking_hop_class,
        ).toBeUndefined();
        expect(
          current.find((r) => String(r._id) === OFFER)?.partner_hidden_reason,
        ).toBeUndefined();
      }
    });

    it('tryHideWhenAutoHideAllowed writes hideSet only when skip_auto_hide is not true and decoy is stored first', async () => {
      await h.seedOffer(liveOfferSeed(OTHER));
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          partner_availability: 'unavailable',
          tracking_liveness_skip_auto_hide: false,
        }),
      );
      const res = await h
        .port()
        .tryHideWhenAutoHideAllowed(new Types.ObjectId(OFFER), {
          tracking_hop_class: 'paused_interstitial',
        });
      expect(res.matchedCount ?? res.n ?? 0).toBe(1);
      const rows = await h.offers();
      expect(
        rows.find((r) => String(r._id) === OFFER)?.tracking_hop_class,
      ).toBe('paused_interstitial');
      expect(
        rows.find((r) => String(r._id) === OTHER)?.tracking_hop_class,
      ).toBeUndefined();

      await h.reset();
      await h.seedOffer(liveOfferSeed(OTHER));
      await h.seedOffer(
        omitFields(
          liveOfferSeed(OFFER, { partner_availability: 'unavailable' }),
          ['tracking_liveness_skip_auto_hide'],
        ),
      );
      const missingSkipRes = await h
        .port()
        .tryHideWhenAutoHideAllowed(new Types.ObjectId(OFFER), {
          tracking_hop_class: 'paused_interstitial',
        });
      expect(missingSkipRes.matchedCount ?? missingSkipRes.n ?? 0).toBe(1);
      const missingSkipRows = await h.offers();
      expect(
        missingSkipRows.find((r) => String(r._id) === OFFER)
          ?.tracking_hop_class,
      ).toBe('paused_interstitial');
      expect(
        missingSkipRows.find((r) => String(r._id) === OTHER)
          ?.tracking_hop_class,
      ).toBeUndefined();

      await h.reset();
      await h.seedOffer(liveOfferSeed(OTHER));
      await h.seedOffer(
        liveOfferSeed(OFFER, { tracking_liveness_skip_auto_hide: true }),
      );
      const blocked = await h
        .port()
        .tryHideWhenAutoHideAllowed(new Types.ObjectId(OFFER), {
          tracking_hop_class: 'paused_interstitial',
        });
      expect(blocked.matchedCount ?? blocked.n ?? 0).toBe(0);
    });

    it('persistHopFieldsFallback writes only the named offer when a decoy is stored first', async () => {
      await h.seedOffer(
        liveOfferSeed(OTHER, {
          tracking_hop_class: 'merchant',
          partner_availability: 'available',
        }),
      );
      await h.seedOffer(
        liveOfferSeed(OFFER, {
          tracking_liveness_skip_auto_hide: true,
          partner_availability: 'unavailable',
        }),
      );
      await h.port().persistHopFieldsFallback(new Types.ObjectId(OFFER), {
        tracking_hop_class: 'paused_interstitial',
        tracking_hop_status: 200,
      });
      const rows = await h.offers();
      expect(rows.find((r) => String(r._id) === OFFER)).toMatchObject({
        tracking_hop_class: 'paused_interstitial',
        tracking_hop_status: 200,
      });
      expect(rows.find((r) => String(r._id) === OTHER)).toMatchObject({
        tracking_hop_class: 'merchant',
        partner_availability: 'available',
      });
    });

    it('ensureRunIndexesOrThrow resolves when ready and rethrows a stored setup error', async () => {
      await expect(h.port().ensureRunIndexesOrThrow()).resolves.toBeUndefined();

      const broken = h.broken('run-index');
      await broken.startRunIndexSetup();
      await expect(broken.ensureRunIndexesOrThrow()).rejects.toThrow();
    });

    describe('store failures throw', () => {
      it('offer read', async () => {
        await expect(
          h.broken('offer-read').findOfferById(new Types.ObjectId(OFFER)),
        ).rejects.toThrow();
      });
      it('offer write', async () => {
        await expect(
          h.broken('offer-write').patchOfferById(new Types.ObjectId(OFFER), {
            partner_availability: 'available',
          }),
        ).rejects.toThrow();
      });
      it('run read', async () => {
        await h.seedRun({
          _id: new Types.ObjectId(RUN),
          kind: 'catalog_sync',
          status: 'queued',
          actor_type: 'admin',
          actor_id: 'a',
          actor_label: 'A',
          country_set: 'all',
        });
        await expect(
          h.broken('run-read').findRunById(new Types.ObjectId(RUN)),
        ).rejects.toThrow();
      });
      it('run write (non-duplicate error stays itself)', async () => {
        let caught: unknown;
        try {
          await h
            .broken('run-write')
            .createQueuedRun({ kind: 'catalog_sync', status: 'queued' });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(caught).not.toBeInstanceOf(TrackingLivenessInflightJobError);
      });
    });

    it('startRunIndexSetup logs index setup failures at error level', async () => {
      const capture = captureEveryLog();
      try {
        await h.broken('run-index').startRunIndexSetup();
      } finally {
        capture.restore();
      }
      expect(capture.calls).toEqual([
        expect.objectContaining({
          via: 'Logger.prototype.error',
          args: [
            expect.stringMatching(
              /^Tracking liveness run index setup failed: .+/,
            ),
          ],
        }),
      ]);
    });

    it('countCatalogOffers propagates synchronous countDocuments throws without deferring to a rejected promise', async () => {
      let returned: unknown;
      try {
        expect(() => {
          returned = h
            .broken('offer-count-sync')
            .countCatalogOffers({ source: 'involve' });
        }).toThrow('offer count sync down');
      } finally {
        await Promise.resolve(returned).catch(() => undefined);
      }
    });

    it('listHealthPage propagates synchronous aggregate throws without deferring to a rejected promise', async () => {
      let returned: unknown;
      try {
        expect(() => {
          returned = h
            .broken('offer-aggregate-sync')
            .listHealthPage({ source: 'involve' }, 1, 10);
        }).toThrow('offer aggregate sync down');
      } finally {
        await Promise.resolve(returned).catch(() => undefined);
      }
    });

    it('groupHopClassCounts propagates synchronous aggregate throws without deferring to a rejected promise', async () => {
      let returned: unknown;
      try {
        expect(() => {
          returned = h
            .broken('offer-aggregate-sync')
            .groupHopClassCounts({ source: 'involve' });
        }).toThrow('offer aggregate sync down');
      } finally {
        await Promise.resolve(returned).catch(() => undefined);
      }
    });

    it('findLastSucceededCatalogProbe propagates synchronous findOne throws without deferring to a rejected promise', async () => {
      let returned: unknown;
      try {
        expect(() => {
          returned = h
            .broken('run-findOne-sync')
            .findLastSucceededCatalogProbe();
        }).toThrow('run findOne sync down');
      } finally {
        await Promise.resolve(returned).catch(() => undefined);
      }
    });

    it('listHealth + summaryCounts Promise.all sends commands in main’s order', async () => {
      const filter = { source: 'involve', _id: { $in: [] } };
      const port = h.port();
      const summaryCounts = async () =>
        Promise.all([
          port.groupHopClassCounts(filter),
          port.countCatalogOffers({
            ...filter,
            partner_availability: 'unavailable',
          }),
          port.findLastSucceededCatalogProbe(),
        ]);
      const commands = await h.recordListHealthCommands(() =>
        Promise.all([
          port.countCatalogOffers(filter),
          port.listHealthPage(filter, 1, 10),
          summaryCounts(),
        ]),
      );
      expect(commands).toEqual([
        'groupHopClassCounts',
        'countCatalogOffers:unavailable',
        'findLastSucceededCatalogProbe',
        'countCatalogOffers:total',
        'listHealthPage',
      ]);
    });
  });
}
