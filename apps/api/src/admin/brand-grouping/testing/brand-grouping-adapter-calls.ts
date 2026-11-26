import { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { CategoryMediaAsset } from 'src/offer/schemas/category.schema';
import { exact } from 'src/offer/testing/exact-command-log';

import {
  BRAND_PAGE_BRAND_FIELDS,
  BRAND_PAGE_OFFER_FIELDS,
} from '../../brand-pages/brand-page.util';
import type { BrandGroupingPort } from '../brand-grouping.port';
import type { BrandGroupingBrandSnapshot } from '../brand-grouping.schema';
import {
  IN_THE_RUN,
  type FakeBrandGroupingStore,
  type FakeGroupingCall,
} from './fake-brand-grouping-models';

/**
 * Every call `MongoBrandGroupingAdapter` sends, method by method, as the
 * fake store logs it (#6402 Part 37): the model, the method, the arguments as
 * exact JSON text in their key order (so the filter, update, projection, sort,
 * limit and options are pinned, and so is the number of arguments), and the
 * chain (`lean`, `exec`, `session`, `select`, ...) in the order it was built.
 * Each entry is the call `BrandGroupingService` sent before the move.
 *
 * `inRun` is whether the call was given a transaction token: its `.session()`
 * step and its options then name the run's session, and without one they say
 * "no session" (`.session(null)`, and no options at all).
 *
 * Shared by `brand-grouping.mongo.adapter.spec.ts` (the exact calls) and
 * `brand-grouping.wiring.spec.ts` (which model each method reaches).
 */
export type AdapterCase = {
  name: string;
  /** Whether the method takes a transaction token (it is run once with one, once without). */
  takesToken: boolean;
  /** Rows the call needs stored, and what `run` takes from them; the log is cleared after. */
  prepare?: (
    store: FakeBrandGroupingStore,
    port: BrandGroupingPort,
  ) => Promise<unknown>;
  run: (
    port: BrandGroupingPort,
    tx: TransactionToken | null,
    prepared: unknown,
  ) => Promise<unknown>;
  /** The calls it sends, in order. */
  calls: (inRun: boolean, prepared: unknown) => FakeGroupingCall[];
};

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const offerHex = (n: number) => hexOf('6437a1', n);
const brandHex = (n: number) => hexOf('6437b2', n);
const groupingHex = (n: number) => hexOf('6437c3', n);
const oid = (hex: string) => new Types.ObjectId(hex);

/** The time the clock is frozen at for these calls. */
export const FROZEN_AT = new Date('2026-11-21T05:00:00.000Z');
const AT = new Date('2026-11-20T05:00:00.000Z');

const text = (...args: unknown[]) => JSON.stringify(exact(args));
type Step = [string, ...unknown[]];
const call = (
  model: FakeGroupingCall['model'],
  method: string,
  args: unknown[],
  chain: Step[] = [],
): FakeGroupingCall => ({ model, method, text: text(...args), chain });

const lean: Step[] = [['lean'], ['then']];
const session = (inRun: boolean): Step => [
  'session',
  inRun ? IN_THE_RUN : null,
];
const options = (inRun: boolean) =>
  inRun ? { session: IN_THE_RUN } : undefined;

// #5549: `offer_id` tells Involve's duplicate rows of one campaign apart.
const OFFER_FIELDS = `${BRAND_PAGE_OFFER_FIELDS} logo_asset banner_asset offer_id`;
const MARKET_FIELDS = 'countries countries_iso';
const BRAND_FIELDS = `${BRAND_PAGE_BRAND_FIELDS} brand_slug disabled`;

const ASSET: CategoryMediaAsset = {
  provider: 'legacy-unverified',
  ownership: 'legacy-unverified',
  url: 'https://media.example.invalid/new-logo.png',
  original_name: 'new-logo.png',
  content_type: 'image/png',
  uploaded_at: AT,
  width: 64,
  height: 64,
  size_bytes: 1024,
};
const FROM: BrandGroupingBrandSnapshot = {
  brand_name: 'Synthetic Brand',
  brand_slug: 'synthetic_brand',
  logo: 'https://media.example.invalid/old-logo.png',
  logo_asset: null,
  banner: null,
  banner_asset: null,
};
const TO: BrandGroupingBrandSnapshot = {
  brand_name: 'Synthetic Brand',
  brand_slug: 'synthetic_brand',
  logo: ASSET.url,
  logo_asset: ASSET,
  banner: 'https://media.example.invalid/new-banner.png',
  banner_asset: null,
};
const RESULT = {
  reverted: [offerHex(1)],
  skipped: [],
  source_deleted: [],
  brand_removed: false,
  media_restored: true,
  notes: ['kept'],
};
const NEW_GROUPING = {
  request_id: 'req-1',
  payload_hash: 'hash-1',
  country: 'TH',
  brand_id: brandHex(2),
  brand_created: true,
  links: [
    { offer_id: offerHex(1), before_brand_id: null },
    { offer_id: offerHex(2), before_brand_id: brandHex(3) },
  ],
  brand_before: null,
  brand_after: TO,
  status: 'applied' as const,
  applied_by: { id: 'admin-1', label: 'ops@example.invalid' },
  applied_at: AT,
};
const INVOLVE_ROW = { _id: offerHex(1), source: 'involve', offer_id: 8001 };
const DUPLICATE_FILTER = {
  source: { $in: ['involve', null] },
  offer_id: { $in: [8001] },
  _id: { $nin: [oid(offerHex(1))] },
};
const STORED_BRAND = {
  _id: oid(brandHex(2)),
  brand_name: 'Synthetic Brand',
  brand_slug: 'synthetic_brand',
  default_country: 'TH',
  legacy_flag: 'kept',
  createdAt: AT,
  updatedAt: AT,
  __v: 0,
};
const copyOfBrand = async (
  store: FakeBrandGroupingStore,
  port: BrandGroupingPort,
) => {
  store.insert('brands', [STORED_BRAND]);
  return port.copyBrand(brandHex(2), null);
};

export const ADAPTER_CASES: AdapterCase[] = [
  {
    name: 'findGroupingByRequest',
    takesToken: false,
    run: (p) => p.findGroupingByRequest('req-1'),
    calls: () => [
      call('BrandGrouping', 'findOne', [{ request_id: 'req-1' }], lean),
    ],
  },
  {
    name: 'findGrouping',
    takesToken: false,
    run: (p) => p.findGrouping(groupingHex(1)),
    calls: () => [
      call('BrandGrouping', 'findById', [oid(groupingHex(1))], lean),
    ],
  },
  {
    name: 'listGroupings (every market)',
    takesToken: false,
    run: (p) => p.listGroupings({ by: 'every-market' }, 20),
    calls: () => [
      call(
        'BrandGrouping',
        'find',
        [{}],
        [['sort', { applied_at: -1 }], ['limit', 20], ...lean],
      ),
    ],
  },
  {
    name: 'listGroupings (a market)',
    takesToken: false,
    run: (p) => p.listGroupings({ by: 'market', market: 'TH' }, 5),
    calls: () => [
      call(
        'BrandGrouping',
        'find',
        [{ country: 'TH' }],
        [['sort', { applied_at: -1 }], ['limit', 5], ...lean],
      ),
    ],
  },
  {
    name: 'listGroupings (a list of markets)',
    takesToken: false,
    run: (p) => p.listGroupings({ by: 'markets', markets: ['TH', 'SG'] }, 7),
    calls: () => [
      call(
        'BrandGrouping',
        'find',
        [{ country: { $in: ['TH', 'SG'] } }],
        [['sort', { applied_at: -1 }], ['limit', 7], ...lean],
      ),
    ],
  },
  {
    name: 'offersByIds (planner fields)',
    takesToken: false,
    run: (p) => p.offersByIds([offerHex(1), offerHex(2)], 'planner'),
    calls: () => [
      call(
        'Offer',
        'find',
        [{ _id: { $in: [oid(offerHex(1)), oid(offerHex(2))] } }, OFFER_FIELDS],
        lean,
      ),
    ],
  },
  {
    name: 'offersByIds (market fields)',
    takesToken: false,
    run: (p) => p.offersByIds([offerHex(1)], 'markets'),
    calls: () => [
      call(
        'Offer',
        'find',
        [{ _id: { $in: [oid(offerHex(1))] } }, MARKET_FIELDS],
        lean,
      ),
    ],
  },
  {
    name: 'offersOfBrand (planner fields)',
    takesToken: false,
    run: (p) => p.offersOfBrand(brandHex(2), 'planner'),
    calls: () => [
      call(
        'Offer',
        'find',
        [{ brand_id: oid(brandHex(2)) }, OFFER_FIELDS],
        lean,
      ),
    ],
  },
  {
    name: 'offersOfBrand (market fields)',
    takesToken: false,
    run: (p) => p.offersOfBrand(brandHex(2), 'markets'),
    calls: () => [
      call(
        'Offer',
        'find',
        [{ brand_id: oid(brandHex(2)) }, MARKET_FIELDS],
        lean,
      ),
    ],
  },
  {
    name: 'offersOfBrands',
    takesToken: false,
    run: (p) => p.offersOfBrands([brandHex(2), brandHex(3)]),
    calls: () => [
      call(
        'Offer',
        'find',
        [
          { brand_id: { $in: [oid(brandHex(2)), oid(brandHex(3))] } },
          OFFER_FIELDS,
        ],
        lean,
      ),
    ],
  },
  {
    name: 'brandById',
    takesToken: false,
    run: (p) => p.brandById(brandHex(2)),
    calls: () => [
      call('Brand', 'findById', [oid(brandHex(2)), BRAND_FIELDS], lean),
    ],
  },
  {
    name: 'brandsByIds',
    takesToken: false,
    run: (p) => p.brandsByIds([brandHex(2), brandHex(3)]),
    calls: () => [
      call(
        'Brand',
        'find',
        [{ _id: { $in: [oid(brandHex(2)), oid(brandHex(3))] } }, BRAND_FIELDS],
        lean,
      ),
    ],
  },
  {
    name: 'brandBySlug',
    takesToken: false,
    run: (p) => p.brandBySlug('synthetic_brand'),
    calls: () => [
      call(
        'Brand',
        'findOne',
        [{ brand_slug: 'synthetic_brand' }, '_id brand_name'],
        lean,
      ),
    ],
  },
  {
    name: 'routesBetween',
    takesToken: false,
    run: (p) =>
      p.routesBetween([brandHex(2), brandHex(3)], [offerHex(1), offerHex(2)]),
    calls: () => [
      call(
        'BrandRoute',
        'find',
        [
          {
            brand_id: { $in: [oid(brandHex(2)), oid(brandHex(3))] },
            integration_id: { $in: [oid(offerHex(1)), oid(offerHex(2))] },
          },
          'brand_id integration_id',
        ],
        lean,
      ),
    ],
  },
  {
    name: 'offersSplitFromDuplicate (in any brand)',
    takesToken: false,
    run: (p) => p.offersSplitFromDuplicate([INVOLVE_ROW], null),
    calls: () => [
      call(
        'Offer',
        'find',
        [DUPLICATE_FILTER],
        [['select', 'offer_id brand_id'], ['lean'], ['exec']],
      ),
    ],
  },
  {
    name: 'offersSplitFromDuplicate (outside a brand)',
    takesToken: false,
    run: (p) => p.offersSplitFromDuplicate([INVOLVE_ROW], brandHex(2)),
    calls: () => [
      call(
        'Offer',
        'find',
        [DUPLICATE_FILTER],
        [['select', 'offer_id brand_id'], ['lean'], ['exec']],
      ),
    ],
  },
  {
    name: 'countRoutesToLink',
    takesToken: true,
    run: (p, tx) => p.countRoutesToLink(brandHex(2), offerHex(1), tx),
    calls: (inRun) => [
      call(
        'BrandRoute',
        'countDocuments',
        [{ brand_id: oid(brandHex(2)), integration_id: oid(offerHex(1)) }],
        [session(inRun), ['exec']],
      ),
    ],
  },
  {
    name: 'countRoutes',
    takesToken: true,
    run: (p, tx) => p.countRoutes(brandHex(2), tx),
    calls: (inRun) => [
      call(
        'BrandRoute',
        'countDocuments',
        [{ brand_id: oid(brandHex(2)) }],
        [session(inRun), ['exec']],
      ),
    ],
  },
  {
    name: 'countLinks',
    takesToken: true,
    run: (p, tx) => p.countLinks(brandHex(2), tx),
    calls: (inRun) => [
      call(
        'Offer',
        'countDocuments',
        [{ brand_id: oid(brandHex(2)) }],
        [session(inRun), ['exec']],
      ),
    ],
  },
  {
    name: 'countGroupingsMovingOut',
    takesToken: true,
    run: (p, tx) => p.countGroupingsMovingOut(brandHex(2), tx),
    calls: (inRun) => [
      call(
        'BrandGrouping',
        'countDocuments',
        [{ status: 'applied', 'links.before_brand_id': oid(brandHex(2)) }],
        [session(inRun), ['exec']],
      ),
    ],
  },
  {
    name: 'involveFieldsOf',
    takesToken: true,
    run: (p, tx) => p.involveFieldsOf([offerHex(1), offerHex(2)], tx),
    calls: (inRun) => [
      call(
        'Offer',
        'find',
        [
          { _id: { $in: [oid(offerHex(1)), oid(offerHex(2))] } },
          'source offer_id',
        ],
        [session(inRun), ...lean],
      ),
    ],
  },
  {
    name: 'copyBrand',
    takesToken: true,
    run: (p, tx) => p.copyBrand(brandHex(2), tx),
    calls: (inRun) => [
      call('Brand', 'findById', [oid(brandHex(2))], [session(inRun), ...lean]),
    ],
  },
  {
    name: 'duplicateHeldElsewhere',
    takesToken: true,
    run: (p, tx) => p.duplicateHeldElsewhere([INVOLVE_ROW], brandHex(2), tx),
    calls: (inRun) => [
      call(
        'Offer',
        'find',
        [DUPLICATE_FILTER],
        [['select', 'offer_id brand_id'], session(inRun), ['lean'], ['exec']],
      ),
    ],
  },
  {
    name: 'createBrand (no images)',
    takesToken: true,
    run: (p, tx) =>
      p.createBrand(
        {
          _id: brandHex(2),
          brand_name: 'Synthetic Brand',
          brand_slug: 'synthetic_brand',
          default_country: 'TH',
        },
        tx,
      ),
    calls: (inRun) => [
      call('Brand', 'create', [
        [
          {
            _id: oid(brandHex(2)),
            brand_name: 'Synthetic Brand',
            brand_slug: 'synthetic_brand',
            default_country: 'TH',
            is_global: false,
            description: '',
            categories: [],
          },
        ],
        options(inRun),
      ]),
    ],
  },
  {
    name: 'createBrand (both images)',
    takesToken: true,
    run: (p, tx) =>
      p.createBrand(
        {
          _id: brandHex(2),
          brand_name: 'Synthetic Brand',
          brand_slug: 'synthetic_brand',
          default_country: 'TH',
          logo: { url: ASSET.url, asset: ASSET },
          banner: { url: 'https://media.example.invalid/banner.png' },
        },
        tx,
      ),
    calls: (inRun) => [
      call('Brand', 'create', [
        [
          {
            _id: oid(brandHex(2)),
            brand_name: 'Synthetic Brand',
            brand_slug: 'synthetic_brand',
            default_country: 'TH',
            is_global: false,
            description: '',
            categories: [],
            logo: ASSET.url,
            logo_asset: ASSET,
            banner: 'https://media.example.invalid/banner.png',
            banner_asset: undefined,
          },
        ],
        options(inRun),
      ]),
    ],
  },
  {
    name: 'setBrandMedia',
    takesToken: true,
    run: (p, tx) =>
      p.setBrandMedia(brandHex(2), ['logo', 'banner'], FROM, TO, tx),
    calls: (inRun) => [
      call('Brand', 'updateOne', [
        { _id: oid(brandHex(2)), logo: FROM.logo, banner: null },
        {
          $set: {
            logo: TO.logo,
            logo_asset: ASSET,
            banner: TO.banner,
            banner_asset: null,
          },
        },
        options(inRun),
      ]),
    ],
  },
  {
    name: 'moveLink (out of a brand)',
    takesToken: true,
    run: (p, tx) => p.moveLink(offerHex(1), brandHex(3), brandHex(2), tx),
    calls: (inRun) => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(1)), brand_id: oid(brandHex(3)) },
        { $set: { brand_id: oid(brandHex(2)) } },
        options(inRun),
      ]),
    ],
  },
  {
    name: 'moveLink (out of no brand)',
    takesToken: true,
    run: (p, tx) => p.moveLink(offerHex(1), null, brandHex(2), tx),
    calls: (inRun) => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(1)), brand_id: null },
        { $set: { brand_id: oid(brandHex(2)) } },
        options(inRun),
      ]),
    ],
  },
  {
    name: 'holdDuplicates',
    takesToken: true,
    prepare: async (store) => {
      store.insert('offers', [
        {
          _id: oid(offerHex(5)),
          offer_id: 8001,
          offer_name: 'Legacy duplicate',
          createdAt: AT,
          updatedAt: AT,
          __v: 0,
        },
      ]);
    },
    run: (p, tx) => p.holdDuplicates([INVOLVE_ROW], brandHex(2), tx),
    calls: (inRun) => [
      call(
        'Offer',
        'find',
        [DUPLICATE_FILTER],
        [['select', '_id'], session(inRun), ['lean'], ['exec']],
      ),
      call('Offer', 'updateOne', [
        {
          _id: oid(offerHex(5)),
          brand_id: { $in: [null, oid(brandHex(2))] },
        },
        { $set: { updatedAt: FROZEN_AT } },
        options(inRun),
      ]),
    ],
  },
  {
    name: 'touchLiveBrand',
    takesToken: true,
    run: (p, tx) => p.touchLiveBrand(brandHex(2), tx),
    calls: (inRun) => [
      call('Brand', 'updateOne', [
        { _id: oid(brandHex(2)), disabled: { $ne: true } },
        { $set: { updatedAt: FROZEN_AT } },
        options(inRun),
      ]),
    ],
  },
  {
    name: 'createGrouping',
    takesToken: true,
    run: (p, tx) => p.createGrouping(NEW_GROUPING, tx),
    calls: (inRun) => [
      call('BrandGrouping', 'create', [
        [
          {
            request_id: 'req-1',
            payload_hash: 'hash-1',
            country: 'TH',
            brand_id: oid(brandHex(2)),
            brand_created: true,
            links: [
              { offer_id: oid(offerHex(1)), before_brand_id: null },
              { offer_id: oid(offerHex(2)), before_brand_id: oid(brandHex(3)) },
            ],
            brand_before: null,
            brand_after: TO,
            status: 'applied',
            applied_by: { id: 'admin-1', label: 'ops@example.invalid' },
            applied_at: AT,
          },
        ],
        options(inRun),
      ]),
    ],
  },
  {
    name: 'revertLink (to a brand)',
    takesToken: true,
    run: (p, tx) => p.revertLink(offerHex(1), brandHex(2), brandHex(3), tx),
    calls: (inRun) => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(1)), brand_id: oid(brandHex(2)) },
        { $set: { brand_id: oid(brandHex(3)) } },
        options(inRun),
      ]),
    ],
  },
  {
    name: 'revertLink (to no brand)',
    takesToken: true,
    run: (p, tx) => p.revertLink(offerHex(1), brandHex(2), null, tx),
    calls: (inRun) => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(1)), brand_id: oid(brandHex(2)) },
        { $unset: { brand_id: 1 } },
        options(inRun),
      ]),
    ],
  },
  {
    name: 'deleteBrand',
    takesToken: true,
    run: (p, tx) => p.deleteBrand(brandHex(2), tx),
    calls: (inRun) => [
      call('Brand', 'deleteOne', [{ _id: oid(brandHex(2)) }, options(inRun)]),
    ],
  },
  {
    name: 'reinsertBrand',
    takesToken: true,
    prepare: copyOfBrand,
    run: (p, tx, copy) => {
      // The brand is not there to be put back over: remove it, as Undo had.
      return p
        .deleteBrand(brandHex(2), null)
        .then(() => p.reinsertBrand(copy as never, tx));
    },
    calls: (inRun) => [
      call('Brand', 'deleteOne', [{ _id: oid(brandHex(2)) }, undefined]),
      call('Brand', 'collection.insertOne', [STORED_BRAND, options(inRun)]),
    ],
  },
  {
    name: 'restoreBrandMedia',
    takesToken: true,
    run: (p, tx) =>
      p.restoreBrandMedia(brandHex(2), ['logo', 'banner'], TO, FROM, tx),
    calls: (inRun) => [
      call('Brand', 'updateOne', [
        { _id: oid(brandHex(2)), logo: TO.logo, banner: TO.banner },
        {
          $set: { logo: FROM.logo },
          $unset: { logo_asset: 1, banner: 1, banner_asset: 1 },
        },
        options(inRun),
      ]),
    ],
  },
  {
    name: 'markUndone',
    takesToken: true,
    run: (p, tx) =>
      p.markUndone(
        groupingHex(1),
        { id: 'admin-2', label: 'two@example.invalid' },
        AT,
        RESULT,
        tx,
      ),
    calls: (inRun) => [
      call(
        'BrandGrouping',
        'findOneAndUpdate',
        [
          { _id: oid(groupingHex(1)), status: 'applied' },
          {
            $set: {
              status: 'undone',
              undone_by: { id: 'admin-2', label: 'two@example.invalid' },
              undone_at: AT,
              undo_result: RESULT,
            },
          },
          inRun
            ? { session: IN_THE_RUN, returnDocument: 'after' }
            : { returnDocument: 'after' },
        ],
        lean,
      ),
    ],
  },
  {
    name: 'discardBrand',
    takesToken: false,
    run: (p) => p.discardBrand(brandHex(2)),
    calls: () => [call('Brand', 'deleteOne', [{ _id: oid(brandHex(2)) }])],
  },
  {
    name: 'putBrandMediaBack',
    takesToken: false,
    run: (p) => p.putBrandMediaBack(brandHex(2), ['logo', 'banner'], FROM),
    calls: () => [
      call('Brand', 'updateOne', [
        { _id: oid(brandHex(2)) },
        {
          $set: { logo: FROM.logo },
          $unset: { logo_asset: 1, banner: 1, banner_asset: 1 },
        },
      ]),
    ],
  },
  {
    name: 'putLinkBack (to a brand)',
    takesToken: false,
    run: (p) => p.putLinkBack(offerHex(1), brandHex(2), brandHex(3)),
    calls: () => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(1)), brand_id: oid(brandHex(2)) },
        { $set: { brand_id: oid(brandHex(3)) } },
      ]),
    ],
  },
  {
    name: 'putLinkBack (to no brand)',
    takesToken: false,
    run: (p) => p.putLinkBack(offerHex(1), brandHex(2), null),
    calls: () => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(1)), brand_id: oid(brandHex(2)) },
        { $unset: { brand_id: 1 } },
      ]),
    ],
  },
  {
    name: 'discardGrouping',
    takesToken: false,
    run: (p) => p.discardGrouping(groupingHex(1)),
    calls: () => [
      call('BrandGrouping', 'deleteOne', [{ _id: oid(groupingHex(1)) }]),
    ],
  },
  {
    name: 'regroupLink',
    takesToken: false,
    run: (p) => p.regroupLink(offerHex(1), brandHex(3), brandHex(2)),
    calls: () => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(1)), brand_id: oid(brandHex(3)) },
        { $set: { brand_id: oid(brandHex(2)) } },
      ]),
    ],
  },
  {
    name: 'putBrandBack',
    takesToken: false,
    prepare: copyOfBrand,
    run: (p, _tx, copy) =>
      p
        .deleteBrand(brandHex(2), null)
        .then(() => p.putBrandBack(copy as never)),
    calls: () => [
      call('Brand', 'deleteOne', [{ _id: oid(brandHex(2)) }, undefined]),
      call('Brand', 'collection.insertOne', [STORED_BRAND]),
    ],
  },
  {
    name: 'reopenGrouping',
    takesToken: false,
    run: (p) => p.reopenGrouping(groupingHex(1)),
    calls: () => [
      call('BrandGrouping', 'updateOne', [
        { _id: oid(groupingHex(1)) },
        {
          $set: { status: 'applied' },
          $unset: { undone_by: 1, undone_at: 1, undo_result: 1 },
        },
      ]),
    ],
  },
];
