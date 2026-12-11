import { Types } from 'mongoose';

import { MULTI_LINK_PARTNER_SOURCES } from 'src/affiliate/multi-link-brands';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

import {
  BRAND_PAGE_BRAND_FIELDS,
  BRAND_PAGE_OFFER_FIELDS,
} from '../brand-page.util';
import type {
  BrandPagesPort,
  MainLinkEntry,
  ProgramOrderEntry,
  SystemPick,
} from '../brand-pages.port';
import { LINK_HEALTH_FIELDS } from '../link-suggestion.util';
import { IN_THE_RUN, type FakeBrandPagesCall } from './fake-brand-pages-models';

/**
 * #6402 Part 40a: what each `BrandPagesPort` method must send, written out as
 * the call `BrandPagesService` made on `origin/main` before the move (model,
 * method, arguments in their key order, and chain), so the adapter spec can
 * check every call of `MongoBrandPagesAdapter` against main's, call for call,
 * and the wiring spec can check that each method reaches exactly the models
 * its calls name. Ids that main handed to the model as text stay text here;
 * ids it handed as ObjectIds are ObjectIds.
 */
export type ExpectedCall = {
  model: FakeBrandPagesCall['model'];
  method: string;
  args: unknown[];
  chain: string[];
};

export type AdapterCase = {
  name: string;
  /** Runs the method; `tx` is the token of a run for a case that takes one, else null. */
  run: (port: BrandPagesPort, tx: TransactionToken | null) => Promise<unknown>;
  /** Whether the case runs inside a transaction. */
  inRun?: boolean;
  calls: () => ExpectedCall[];
};

const hex = (n: number, prefix = '64e0a1') =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const OFFER_1 = hex(1);
const OFFER_2 = hex(2);
const OFFER_3 = hex(3);
const BRAND = hex(9, '64e0b2');
const oid = (value: string) => new Types.ObjectId(value);

const SET_AT = new Date('2026-11-15T05:10:00.000Z');
const TAKEOVER_OFFER_FIELDS = `${BRAND_PAGE_OFFER_FIELDS} partner_hidden_reason`;
const AUTO_PICK_CANDIDATE_FIELDS =
  '_id brand_id source offer_name offer_name_display countries countries_iso is_global disabled status partner_availability cashback_allowed';

const ENTRY: MainLinkEntry = {
  country: 'TH',
  offer_id: OFFER_1,
  set_by: 'synthetic-admin@example.invalid',
  set_at: SET_AT,
};
/** A brand-wide pick kept for a country, a field main never named included. */
const KEPT = {
  country: 'SG',
  offer_id: OFFER_2,
  set_by: 'synthetic-admin@example.invalid',
  set_at: SET_AT,
  note: 'kept from the stored pick',
} as MainLinkEntry;
const ORDER: ProgramOrderEntry = {
  country: 'TH',
  offer_ids: [OFFER_2, OFFER_1],
  in_use_offer_id: OFFER_2,
  set_by: 'synthetic-admin@example.invalid',
  set_at: SET_AT,
};
const ORDER_NONE_IN_USE: ProgramOrderEntry = {
  country: 'MY',
  offer_ids: [OFFER_3],
  in_use_offer_id: null,
  set_by: 'synthetic-admin@example.invalid',
  set_at: SET_AT,
};
const PICK: SystemPick = {
  country: 'TH',
  offer_id: OFFER_1,
  set_by: 'the system',
  set_at: SET_AT,
};

/** main's `replaceCountryEntries`, as the service built it. */
const replaced = (
  field: 'main_links' | 'program_orders',
  countries: string[],
  entries: unknown[],
) => ({
  $concatArrays: [
    {
      $filter: {
        input: { $ifNull: [`$${field}`, []] },
        cond: { $not: [{ $in: ['$$this.country', countries] }] },
      },
    },
    { $literal: entries },
  ],
});

const storedEntry = (entry: MainLinkEntry) => ({
  ...entry,
  offer_id: oid(entry.offer_id),
});
const storedOrder = (entry: ProgramOrderEntry) => ({
  country: entry.country,
  offer_ids: (entry.offer_ids ?? []).map(oid),
  in_use_offer_id:
    typeof entry.in_use_offer_id === 'string'
      ? oid(entry.in_use_offer_id)
      : null,
  set_by: entry.set_by,
  set_at: entry.set_at,
});

export const ADAPTER_CASES: readonly AdapterCase[] = [
  {
    name: 'everyOffer: list and summary (main :616 and :645)',
    run: (port) => port.everyOffer(),
    calls: () => [
      {
        model: 'Offer',
        method: 'find',
        args: [{}, BRAND_PAGE_OFFER_FIELDS],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'brandsByIds: the list rows (main :682), ids as text',
    run: (port) => port.brandsByIds([BRAND, hex(8, '64e0b2')]),
    calls: () => [
      {
        model: 'Brand',
        method: 'find',
        args: [
          { _id: { $in: [BRAND, hex(8, '64e0b2')] } },
          BRAND_PAGE_BRAND_FIELDS,
        ],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'slugTakenByAnotherBrand: the slug check (main :932)',
    run: (port) => port.slugTakenByAnotherBrand('synthetic-new', BRAND),
    calls: () => [
      {
        model: 'Brand',
        method: 'findOne',
        args: [
          {
            $or: [
              { brand_slug: 'synthetic-new' },
              { former_slugs: 'synthetic-new' },
            ],
            _id: { $ne: oid(BRAND) },
          },
        ],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'writeBrandSlug: the slug write (main :952)',
    run: (port) =>
      port.writeBrandSlug(BRAND, 'synthetic-new', ['synthetic-old']),
    calls: () => [
      {
        model: 'Brand',
        method: 'findByIdAndUpdate',
        args: [
          oid(BRAND),
          {
            $set: {
              brand_slug: 'synthetic-new',
              former_slugs: ['synthetic-old'],
            },
          },
          { returnDocument: 'after', runValidators: true },
        ],
        chain: ['exec'],
      },
    ],
  },
  {
    name: 'writeBrandInfo with null: the legacy write (main :973), no options at all',
    run: (port) =>
      port.writeBrandInfo(
        [OFFER_1, OFFER_2],
        { offer_name_display: 'Synthetic', is_platform: true },
        null,
      ),
    calls: () => [
      {
        model: 'Offer',
        method: 'updateMany',
        args: [
          { _id: { $in: [oid(OFFER_1), oid(OFFER_2)] } },
          { $set: { offer_name_display: 'Synthetic', is_platform: true } },
        ],
        chain: ['exec'],
      },
    ],
  },
  {
    name: 'writeBrandInfo with a token: the enforced write (main :976), its session',
    inRun: true,
    run: (port, tx) =>
      port.writeBrandInfo(
        [OFFER_1, OFFER_2],
        { offer_display_tags: { brand_category_enabled: true } },
        tx,
      ),
    calls: () => [
      {
        model: 'Offer',
        method: 'updateMany',
        args: [
          { _id: { $in: [oid(OFFER_1), oid(OFFER_2)] } },
          { $set: { offer_display_tags: { brand_category_enabled: true } } },
          { session: IN_THE_RUN },
        ],
        chain: ['exec'],
      },
    ],
  },
  {
    name: 'replaceProgramOrder: the order write when the Primary stays (main :1140)',
    run: (port) => port.replaceProgramOrder(BRAND, ORDER),
    calls: () => [
      {
        model: 'Brand',
        method: 'updateOne',
        args: [
          { _id: oid(BRAND) },
          [
            {
              $set: {
                program_orders: replaced(
                  'program_orders',
                  ['TH'],
                  [storedOrder(ORDER)],
                ),
              },
            },
          ],
          { updatePipeline: true },
        ],
        chain: ['then'],
      },
    ],
  },
  {
    name: 'saveSystemPick: the guarded system pick (main :1308)',
    run: (port) =>
      port.saveSystemPick(BRAND, PICK, {
        brandWide: 'ALL',
        offerIds: [OFFER_1, OFFER_3],
      }),
    calls: () => [
      {
        model: 'Brand',
        method: 'updateOne',
        args: [
          {
            _id: oid(BRAND),
            'main_links.country': { $ne: 'TH' },
            'program_orders.country': { $ne: 'TH' },
            $nor: [
              {
                main_links: {
                  $elemMatch: {
                    country: 'ALL',
                    offer_id: { $in: [oid(OFFER_1), oid(OFFER_3)] },
                  },
                },
              },
            ],
          },
          [
            {
              $set: {
                main_links: replaced('main_links', ['TH'], [storedEntry(PICK)]),
              },
            },
          ],
          { updatePipeline: true },
        ],
        chain: ['then'],
      },
    ],
  },
  {
    name: 'saveSystemPick (replacing): replaces an existing country pick under optimistic guard (#3883 Option A)',
    run: (port) =>
      port.saveSystemPick(BRAND, PICK, {
        brandWide: 'ALL',
        offerIds: [OFFER_1, OFFER_3],
        replacing: [ENTRY],
      }),
    calls: () => {
      const entryFilter = {
        country: ENTRY.country,
        offer_id: oid(ENTRY.offer_id),
        set_by: ENTRY.set_by ?? null,
        set_at: ENTRY.set_at ?? null,
      };
      return [
        {
          model: 'Brand',
          method: 'updateOne',
          args: [
            {
              _id: oid(BRAND),
              'program_orders.country': { $ne: 'TH' },
              $and: [{ main_links: { $elemMatch: entryFilter } }],
              $nor: [
                {
                  main_links: {
                    $elemMatch: {
                      country: 'ALL',
                      offer_id: { $in: [oid(OFFER_1), oid(OFFER_3)] },
                    },
                  },
                },
                {
                  main_links: {
                    $elemMatch: {
                      country: 'TH',
                      $nor: [entryFilter],
                    },
                  },
                },
              ],
            },
            [
              {
                $set: {
                  main_links: replaced(
                    'main_links',
                    ['TH'],
                    [storedEntry(PICK)],
                  ),
                },
              },
            ],
            { updatePipeline: true },
          ],
          chain: ['then'],
        },
      ];
    },
  },
  {
    name: 'saveSystemPick (allowedBrandWide): allows a broken ALL entry with no country pick (#3883 Option A)',
    run: (port) =>
      port.saveSystemPick(BRAND, PICK, {
        brandWide: 'ALL',
        offerIds: [OFFER_1, OFFER_3],
        allowedBrandWide: [
          {
            country: 'ALL',
            offer_id: OFFER_3,
            set_by: 'synthetic-admin@example.invalid',
          },
        ],
      }),
    calls: () => [
      {
        model: 'Brand',
        method: 'updateOne',
        args: [
          {
            _id: oid(BRAND),
            'main_links.country': { $ne: 'TH' },
            'program_orders.country': { $ne: 'TH' },
            $nor: [
              {
                main_links: {
                  $elemMatch: {
                    country: 'ALL',
                    offer_id: { $in: [oid(OFFER_1), oid(OFFER_3)] },
                    $nor: [
                      {
                        country: 'ALL',
                        offer_id: oid(OFFER_3),
                        set_by: 'synthetic-admin@example.invalid',
                        set_at: null,
                      },
                    ],
                  },
                },
              },
            ],
          },
          [
            {
              $set: {
                main_links: replaced('main_links', ['TH'], [storedEntry(PICK)]),
              },
            },
          ],
          { updatePipeline: true },
        ],
        chain: ['then'],
      },
    ],
  },
  {
    name: 'saveSystemPick (replacing + allowedBrandWide): guards both country and brand-wide entries (#3883 Option A)',
    run: (port) =>
      port.saveSystemPick(BRAND, PICK, {
        brandWide: 'ALL',
        offerIds: [OFFER_1, OFFER_3],
        replacing: [ENTRY],
        allowedBrandWide: [
          {
            country: 'ALL',
            offer_id: OFFER_3,
            set_by: 'synthetic-admin@example.invalid',
            set_at: SET_AT,
          },
        ],
      }),
    calls: () => {
      const entryFilter = {
        country: ENTRY.country,
        offer_id: oid(ENTRY.offer_id),
        set_by: ENTRY.set_by ?? null,
        set_at: ENTRY.set_at ?? null,
      };
      const allFilter = {
        country: 'ALL',
        offer_id: oid(OFFER_3),
        set_by: 'synthetic-admin@example.invalid',
        set_at: SET_AT,
      };
      return [
        {
          model: 'Brand',
          method: 'updateOne',
          args: [
            {
              _id: oid(BRAND),
              'program_orders.country': { $ne: 'TH' },
              $and: [{ main_links: { $elemMatch: entryFilter } }],
              $nor: [
                {
                  main_links: {
                    $elemMatch: {
                      country: 'ALL',
                      offer_id: { $in: [oid(OFFER_1), oid(OFFER_3)] },
                      $nor: [allFilter],
                    },
                  },
                },
                {
                  main_links: {
                    $elemMatch: {
                      country: 'TH',
                      $nor: [entryFilter],
                    },
                  },
                },
              ],
            },
            [
              {
                $set: {
                  main_links: replaced(
                    'main_links',
                    ['TH'],
                    [storedEntry(PICK)],
                  ),
                },
              },
            ],
            { updatePipeline: true },
          ],
          chain: ['then'],
        },
      ];
    },
  },
  {
    name: 'takeBackSystemPick: the pick taken back by all four fields (main :1329)',
    run: (port) => port.takeBackSystemPick(BRAND, PICK),
    calls: () => {
      const same = (field: keyof SystemPick, value: unknown) => ({
        $eq: [`$$this.${field}`, { $literal: value }],
      });
      return [
        {
          model: 'Brand',
          method: 'updateOne',
          args: [
            { _id: oid(BRAND) },
            [
              {
                $set: {
                  main_links: {
                    $filter: {
                      input: { $ifNull: ['$main_links', []] },
                      cond: {
                        $not: [
                          {
                            $and: [
                              same('country', 'TH'),
                              same('offer_id', oid(OFFER_1)),
                              same('set_by', 'the system'),
                              same('set_at', SET_AT),
                            ],
                          },
                        ],
                      },
                    },
                  },
                },
              },
            ],
            { updatePipeline: true },
          ],
          chain: ['then'],
        },
      ];
    },
  },
  {
    name: 'takeBackSystemPick (restore): restores replaced entries only while pick is sole country entry and no saved order exists (#3883 Option A)',
    run: (port) => port.takeBackSystemPick(BRAND, PICK, [ENTRY]),
    calls: () => {
      const same = (field: keyof SystemPick, value: unknown) => ({
        $eq: [`$$this.${field}`, { $literal: value }],
      });
      const pickFilter = {
        country: 'TH',
        offer_id: oid(OFFER_1),
        set_by: 'the system',
        set_at: SET_AT,
      };
      return [
        {
          model: 'Brand',
          method: 'updateOne',
          args: [
            {
              _id: oid(BRAND),
              'program_orders.country': { $ne: 'TH' },
              main_links: { $elemMatch: pickFilter },
              $nor: [
                {
                  main_links: {
                    $elemMatch: {
                      country: 'TH',
                      $nor: [pickFilter],
                    },
                  },
                },
              ],
            },
            [
              {
                $set: {
                  main_links: {
                    $concatArrays: [
                      {
                        $filter: {
                          input: { $ifNull: ['$main_links', []] },
                          cond: {
                            $not: [
                              {
                                $and: [
                                  same('country', 'TH'),
                                  same('offer_id', oid(OFFER_1)),
                                  same('set_by', 'the system'),
                                  same('set_at', SET_AT),
                                ],
                              },
                            ],
                          },
                        },
                      },
                      { $literal: [storedEntry(ENTRY)] },
                    ],
                  },
                },
              },
            ],
            { updatePipeline: true },
          ],
          chain: ['then'],
        },
      ];
    },
  },
  {
    name: 'replaceMainLinks with no order: the main-link write (main :1507)',
    run: (port) =>
      port.replaceMainLinks(BRAND, {
        cleared: ['ALL', 'TH', 'SG'],
        mainLinks: [ENTRY, KEPT],
        orders: [],
      }),
    calls: () => [
      {
        model: 'Brand',
        method: 'updateOne',
        args: [
          { _id: oid(BRAND) },
          [
            {
              $set: {
                main_links: replaced(
                  'main_links',
                  ['ALL', 'TH', 'SG'],
                  [storedEntry(ENTRY), storedEntry(KEPT)],
                ),
              },
            },
          ],
          { updatePipeline: true },
        ],
        chain: ['then'],
      },
    ],
  },
  {
    name: 'replaceMainLinks with orders: the main-link write that leads the orders (main :1507)',
    run: (port) =>
      port.replaceMainLinks(BRAND, {
        cleared: ['TH'],
        mainLinks: [ENTRY],
        orders: [ORDER, ORDER_NONE_IN_USE],
      }),
    calls: () => [
      {
        model: 'Brand',
        method: 'updateOne',
        args: [
          { _id: oid(BRAND) },
          [
            {
              $set: {
                main_links: replaced(
                  'main_links',
                  ['TH'],
                  [storedEntry(ENTRY)],
                ),
                program_orders: replaced(
                  'program_orders',
                  ['TH', 'MY'],
                  [storedOrder(ORDER), storedOrder(ORDER_NONE_IN_USE)],
                ),
              },
            },
          ],
          { updatePipeline: true },
        ],
        chain: ['then'],
      },
    ],
  },
  {
    name: 'brandForPage: the page read of the brand (main :1656), its id as text',
    run: (port) => port.brandForPage(BRAND),
    calls: () => [
      {
        model: 'Brand',
        method: 'findById',
        args: [BRAND, BRAND_PAGE_BRAND_FIELDS],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: "offersOfBrand: the page read of the brand's links (main :1661)",
    run: (port) => port.offersOfBrand(BRAND),
    calls: () => [
      {
        model: 'Offer',
        method: 'find',
        args: [
          { brand_id: oid(BRAND) },
          `${BRAND_PAGE_OFFER_FIELDS} ${LINK_HEALTH_FIELDS}`,
        ],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'unarchivedCouponsOf: the coupons rollup read (main :1768)',
    run: (port) => port.unarchivedCouponsOf([OFFER_1, OFFER_2]),
    calls: () => [
      {
        model: 'Coupon',
        method: 'find',
        args: [
          {
            archived_at: { $exists: false },
            offer_id: { $in: [oid(OFFER_1), oid(OFFER_2)] },
          },
        ],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'firstFeeRate: the fee read (main :1779)',
    run: (port) => port.firstFeeRate(),
    calls: () => [
      {
        model: 'FeeRate',
        method: 'findOne',
        args: [],
        chain: ['lean', 'exec'],
      },
    ],
  },
  {
    name: 'brandsWithSavedProgramOrders: the takeover sweep (program-takeover :276)',
    run: (port) => port.brandsWithSavedProgramOrders(),
    calls: () => [
      {
        model: 'Brand',
        method: 'find',
        args: [{ 'program_orders.0': { $exists: true } }, '_id'],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'brandForProgramTakeover: one check (program-takeover :301)',
    run: (port) => port.brandForProgramTakeover(BRAND),
    calls: () => [
      {
        model: 'Brand',
        method: 'findById',
        args: [BRAND, '_id brand_name program_orders'],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'offersForProgramTakeover: the links of one check (program-takeover :313)',
    run: (port) => port.offersForProgramTakeover(BRAND),
    calls: () => [
      {
        model: 'Offer',
        method: 'find',
        args: [{ brand_id: oid(BRAND) }, TAKEOVER_OFFER_FIELDS],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'moveProgramInUseSnapshot: the snapshot write (program-takeover :335)',
    run: (port) =>
      port.moveProgramInUseSnapshot(BRAND, {
        country: 'TH',
        setAt: SET_AT,
        knownPrevious: true,
        previousInUseOfferId: OFFER_1,
        nextInUseOfferId: OFFER_2,
      }),
    calls: () => [
      {
        model: 'Brand',
        method: 'updateOne',
        args: [
          { _id: oid(BRAND) },
          { $set: { 'program_orders.$[o].in_use_offer_id': oid(OFFER_2) } },
          {
            arrayFilters: [
              {
                'o.country': 'TH',
                'o.set_at': SET_AT,
                'o.in_use_offer_id': oid(OFFER_1),
              },
            ],
          },
        ],
        chain: ['then'],
      },
    ],
  },
  {
    name: 'moveProgramInUseSnapshot (unknown previous): the first snapshot write',
    run: (port) =>
      port.moveProgramInUseSnapshot(BRAND, {
        country: 'TH',
        setAt: SET_AT,
        knownPrevious: false,
        previousInUseOfferId: null,
        nextInUseOfferId: OFFER_2,
      }),
    calls: () => [
      {
        model: 'Brand',
        method: 'updateOne',
        args: [
          { _id: oid(BRAND) },
          { $set: { 'program_orders.$[o].in_use_offer_id': oid(OFFER_2) } },
          {
            arrayFilters: [
              {
                'o.country': 'TH',
                'o.set_at': SET_AT,
                'o.in_use_offer_id': { $exists: false },
              },
            ],
          },
        ],
        chain: ['then'],
      },
    ],
  },
  {
    name: 'moveProgramInUseSnapshot (known null previous): from none in use',
    run: (port) =>
      port.moveProgramInUseSnapshot(BRAND, {
        country: 'TH',
        setAt: SET_AT,
        knownPrevious: true,
        previousInUseOfferId: null,
        nextInUseOfferId: OFFER_2,
      }),
    calls: () => [
      {
        model: 'Brand',
        method: 'updateOne',
        args: [
          { _id: oid(BRAND) },
          { $set: { 'program_orders.$[o].in_use_offer_id': oid(OFFER_2) } },
          {
            arrayFilters: [
              {
                'o.country': 'TH',
                'o.set_at': SET_AT,
                'o.in_use_offer_id': null,
              },
            ],
          },
        ],
        chain: ['then'],
      },
    ],
  },
  {
    name: 'moveProgramInUseSnapshot (next null, null setAt): none can serve',
    run: (port) =>
      port.moveProgramInUseSnapshot(BRAND, {
        country: 'TH',
        setAt: null,
        knownPrevious: true,
        previousInUseOfferId: OFFER_1,
        nextInUseOfferId: null,
      }),
    calls: () => [
      {
        model: 'Brand',
        method: 'updateOne',
        args: [
          { _id: oid(BRAND) },
          { $set: { 'program_orders.$[o].in_use_offer_id': null } },
          {
            arrayFilters: [
              {
                'o.country': 'TH',
                'o.set_at': null,
                'o.in_use_offer_id': oid(OFFER_1),
              },
            ],
          },
        ],
        chain: ['then'],
      },
    ],
  },
  {
    name: 'multiLinkAutoPickCandidates: the daily auto-pick read (main-link-auto-pick.cron :103)',
    run: (port) => port.multiLinkAutoPickCandidates(),
    calls: () => [
      {
        model: 'Offer',
        method: 'find',
        args: [
          {
            ...ACTIVE_OFFER_FILTER,
            source: { $in: [...MULTI_LINK_PARTNER_SOURCES] },
            brand_id: { $ne: null },
          },
          AUTO_PICK_CANDIDATE_FIELDS,
        ],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'brandIdsOfOffers: a grouping undo lookup (program-takeover :451)',
    run: (port) => port.brandIdsOfOffers([OFFER_1, OFFER_3]),
    calls: () => [
      {
        model: 'Offer',
        method: 'find',
        args: [{ _id: { $in: [oid(OFFER_1), oid(OFFER_3)] } }, 'brand_id'],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'brandIdOfOffer: which brand an activity row names (program-takeover :466)',
    run: (port) => port.brandIdOfOffer(OFFER_1),
    calls: () => [
      {
        model: 'Offer',
        method: 'findById',
        args: [OFFER_1, 'brand_id'],
        chain: ['lean', 'then'],
      },
    ],
  },
  {
    name: 'brandsWithOfferInProgramOrders: a deleted programme (program-takeover :473)',
    run: (port) => port.brandsWithOfferInProgramOrders(OFFER_1),
    calls: () => [
      {
        model: 'Brand',
        method: 'find',
        args: [{ 'program_orders.offer_ids': oid(OFFER_1) }, '_id'],
        chain: ['lean', 'then'],
      },
    ],
  },
];
