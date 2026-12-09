import { Brand } from 'src/brand/schemas/brand.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  RECORDING_ADMIN,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import {
  SEEDED_AT,
  brandId,
  brandRow,
  configId,
  offerId,
  offerRow,
} from './testing/merchandising-routes-app';
import {
  useAdminF7MerchandisingApp,
  withInstalled,
} from './admin-f7-merchandising.kit';

/**
 * #6402 Part 24b: what the root admin controller's Top brands routes answer,
 * recorded on today's code before Part 27 moves the Top brands calls of
 * `admin.service.ts` (`getTopBrands`, `saveTopBrands` and their helpers)
 * behind the data-access layer: `GET /admin/top-brands` and
 * `PUT /admin/top-brands`. A save also mirrors the list onto the offers'
 * `extra_store` flag through the offer module's membership adapter
 * (`mirrorTopBrandExtraStoreFlags`), whose writes are recorded too.
 *
 * The app and the effects each step keeps are in
 * `testing/merchandising-routes-app.ts`. Every caller is the recording head
 * office Super Admin unless a step says otherwise.
 *
 * THE MARKET. Head office with no market reads and writes the FIRST stored
 * config, whatever its market (`findOne()`, and `findOneAndUpdate({})`).
 * Head office with a market, a country team and a region use the config of
 * one market (`{ market }`); a country team or a region with no market takes
 * the first of its countries, and a market outside its countries reads
 * nothing and refuses a save.
 *
 * THE DECOYS. A config filter's market clause is pinned by configs of other
 * markets inserted FIRST. The two `extra_store` writes are pinned by offers
 * named for what they differ in: a listed offer, an unlisted offer flagged
 * true, one flagged false and one with no flag at all.
 */
const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const SUPPORT = { role: 'support' };
const APPROVER = { role: 'approver' };
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const EMPTY_REGION = { scope: { kind: 'region', regionIds: ['nowhere'] } };
const NO_SUBJECT = { sub: '', username: '' };
const CUSTOM = (permissions: string[]) => ({
  role: 'synthetic-custom-role',
  permissions,
});

const id = (n: number) => offerId(n).toHexString();
const entry = (n: number, more: Row = {}) => ({
  offerId: id(n),
  cashback: '',
  ...more,
});

/** A row without the listed keys (a stored row that never had them). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/**
 * The offers: 1 and 3 are live Thai offers (1 with brand 1, 3 with none), 2
 * and 10 are Vietnamese with brand 2. 4, 5, 6 and 7 are refused as top brands
 * (disabled, pending review, rejected, a padded upper-case pending review). 8
 * is an unlisted offer flagged as a top brand, 9 one that never had the flag.
 * 11 names its market only by the country's name, as older rows do. 12 holds
 * its brand id as text, as a row written outside the schema can.
 */
const OFFERS: Row[] = [
  offerRow(1, { brand_id: brandId(1), commission_store: 4 }),
  offerRow(2, {
    brand_id: brandId(2),
    commission_store: 3,
    countries_iso: ['VN'],
  }),
  offerRow(3, { commission_store: 2 }),
  offerRow(4, { disabled: true }),
  offerRow(5, { status: 'pending_review' }),
  offerRow(6, { status: 'rejected' }),
  offerRow(7, { status: ' Pending_Review ' }),
  offerRow(8, { extra_store: true }),
  without(offerRow(9), 'extra_store'),
  offerRow(10, {
    brand_id: brandId(2),
    commission_store: 5,
    countries_iso: ['VN'],
  }),
  without(offerRow(11, { countries: 'Thailand' }), 'countries_iso'),
];
/**
 * Brand 2 also has a stored asset for each of its three images, at an address
 * of its own, so each asset the brand read selects changes what the Top
 * brands read shows.
 */
const asset = (name: string) => ({
  url: `https://media.example.invalid/brands/2/${name}-asset.png`,
  content_type: 'image/png',
  uploaded_at: SEEDED_AT,
});
const BRANDS: Row[] = [
  brandRow(1),
  brandRow(2, {
    logo_asset: asset('logo'),
    logo_circle_asset: asset('circle'),
    banner_asset: asset('banner'),
  }),
  brandRow(3),
];

const stored = (n: number, cashback = '9%') => ({
  offerId: id(n),
  cashback,
});

/** A config with no market of its own, as the legacy save leaves one. */
const CONFIG_LEGACY: Row = {
  _id: configId(1),
  brands: [stored(1), stored(3)],
  brandsDesktop: [stored(1), stored(3)],
  brandsMobile: [stored(3)],
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};
const CONFIG_TH: Row = {
  _id: configId(2),
  market: 'TH',
  brands: [stored(3)],
  brandsDesktop: [stored(3)],
  brandsMobile: [stored(1), stored(3)],
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};
const CONFIG_VN: Row = {
  _id: configId(3),
  market: 'VN',
  brands: [stored(2)],
  brandsDesktop: [stored(2)],
  brandsMobile: [stored(10), stored(2)],
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

const query = (market?: string) =>
  market === undefined ? '' : `?market=${encodeURIComponent(market)}`;
const read = (market?: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/top-brands${query(market)}`,
});
const save = (body: unknown, market?: string): RecordedRequest => ({
  method: 'PUT',
  path: `/admin/top-brands${query(market)}`,
  body,
});
const devices = (desktop: number[], mobile: number[]) => ({
  brandsDesktop: desktop.map((n) => entry(n)),
  brandsMobile: mobile.map((n) => entry(n)),
});

describePg('admin Top brands routes, recorded on real MongoDB', () => {
  const app = useAdminF7MerchandisingApp(
    'admin-top-brands',
    caller,
    () => ({
      offers: OFFERS,
      brands: BRANDS,
      topBrands: [CONFIG_LEGACY, CONFIG_TH, CONFIG_VN],
    }),
    {
      ignoreEtag: true,
      notPostgres: [
        '118-an-offer-whose-brand-id-is-text-fails-the-brand-read-cast.json',
        '361-an-offer-whose-brand-id-is-text-fails-the-audit-brand-read-cast-before-any-write.json',
      ],
    },
  );
  const { step, failOn, failService } = app;
  const config = { name: TopBrandConfig.name };
  const offers = { name: Offer.name };
  const brands = { name: Brand.name };
  const audit = AdminActivityService.prototype;

  describe('GET /admin/top-brands', () => {
    step('100-viewer-reads-the-first-stored-config', read(), { as: VIEWER });
    step('101-custom-role-is-refused-the-read-names-no-permission', read(), {
      as: CUSTOM(['banner:manage']),
    });
    step(
      '102-head-office-with-no-market-reads-the-first-config-even-when-it-is-vietnams',
      read(),
      { world: { topBrands: [CONFIG_VN, CONFIG_LEGACY, CONFIG_TH] } },
    );
    step(
      '103-vietnam-reads-the-vietnam-config-past-other-configs-first',
      read('VN'),
    );
    step('104-lower-case-th-reads-the-thai-config', read('th'), {
      world: { topBrands: [CONFIG_LEGACY, CONFIG_VN, CONFIG_TH] },
    });
    step(
      '105-head-office-market-that-is-not-a-code-reads-market-a-and-finds-none',
      read('Thailand'),
    );
    step('106-country-team-with-no-market-reads-its-own-thai-config', read(), {
      as: THAILAND,
    });
    step(
      '107-country-team-asking-for-vietnam-reads-nothing-and-sends-no-command',
      read('VN'),
      { as: THAILAND },
    );
    step('108-region-with-no-market-reads-its-first-country-thailand', read(), {
      as: REGION,
    });
    step('109-region-with-no-markets-reads-nothing', read(), {
      as: EMPTY_REGION,
    });
    step(
      '110-a-config-with-only-the-legacy-list-shows-it-for-both-devices',
      read(),
      {
        world: {
          topBrands: [without(CONFIG_LEGACY, 'brandsDesktop', 'brandsMobile')],
        },
      },
    );
    step(
      '111-a-cleared-mobile-list-stays-empty-and-a-null-desktop-list-falls-back',
      read(),
      {
        world: {
          topBrands: [
            { ...CONFIG_LEGACY, brandsDesktop: null, brandsMobile: [] },
          ],
        },
      },
    );
    step(
      '112-an-entry-for-a-missing-offer-stays-in-the-order-with-no-item',
      read(),
      {
        world: {
          topBrands: [
            {
              ...CONFIG_LEGACY,
              brandsDesktop: [stored(1), stored(99)],
              brandsMobile: [stored(99)],
            },
          ],
        },
      },
    );
    step('113-repeated-and-blank-stored-entries-are-shown-once', read(), {
      world: {
        topBrands: [
          {
            ...CONFIG_LEGACY,
            brandsDesktop: [stored(1), { offerId: '  ' }, stored(1), stored(3)],
            brandsMobile: [{ offerId: ` ${id(3)} ` }],
          },
        ],
      },
    });
    step('114-no-config-answers-empty-lists-and-reads-no-offer', read(), {
      world: { topBrands: [] },
    });
    step('115-a-config-with-empty-lists-reads-no-offer', read(), {
      world: {
        topBrands: [
          { ...CONFIG_LEGACY, brands: [], brandsDesktop: [], brandsMobile: [] },
        ],
      },
    });
    step('116-a-listed-offer-with-no-brand-reads-no-brand', read(), {
      world: {
        topBrands: [
          {
            ...CONFIG_LEGACY,
            brandsDesktop: [stored(3)],
            brandsMobile: [stored(3)],
          },
        ],
      },
    });
    step(
      '117-a-stored-entry-that-is-not-an-id-fails-the-offer-read-cast',
      read(),
      {
        world: {
          topBrands: [
            {
              ...CONFIG_LEGACY,
              brandsDesktop: [
                stored(1),
                { offerId: 'legacy-offer', cashback: '' },
              ],
            },
          ],
        },
      },
    );
    it('118-an-offer-whose-brand-id-is-text-fails-the-brand-read-cast', async () => {
      // PG DDL `offers_brand_id_objectid` forbids non-ObjectId `brand_id` ('legacy-brand').
      const offersTbl = `${app.getCtx().schema}.offers`;
      await expect(
        app
          .getCtx()
          .pool.query(
            `INSERT INTO ${offersTbl} (id, offer_id, merchant_id, offer_name, brand_id) VALUES ($1, 1, 1, 'x', 'legacy-brand')`,
            [offerId(12).toHexString()],
          ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'offers_brand_id_objectid',
      });
    });
    step('180-config-read-fails', read(), {
      around: withInstalled(failOn(config, 'findOne', 1)),
    });
    step('181-offer-read-fails', read(), {
      around: withInstalled(
        failOn(offers, 'find', 1, {
          bucket: 'topBrands',
          portMethod: 'listedOffers',
        }),
      ),
    });
    step('182-brand-read-fails', read(), {
      around: withInstalled(
        failOn(brands, 'find', 1, {
          bucket: 'topBrands',
          portMethod: 'listedBrands',
        }),
      ),
    });
    step('183-vietnam-config-read-fails', read('VN'), {
      around: withInstalled(failOn(config, 'findOne', 1)),
    });
  });

  describe('PUT /admin/top-brands: who may save', () => {
    step('300-viewer-is-refused-before-any-read', save(devices([1], [3])), {
      as: VIEWER,
    });
    step('301-support-is-refused-before-any-read', save(devices([1], [3])), {
      as: SUPPORT,
    });
    step('302-approver-saves', save(devices([1], [3])), { as: APPROVER });
    step('303-custom-role-with-brands-manage-saves', save(devices([1], [3])), {
      as: CUSTOM(['brands:manage']),
    });
    step(
      '304-custom-role-without-brands-manage-is-refused',
      save(devices([1], [3])),
      { as: CUSTOM(['banner:manage']) },
    );
    step(
      '305-caller-with-no-subject-is-refused-before-any-read',
      save(devices([1], [3])),
      { as: NO_SUBJECT },
    );
    step('306-country-team-saves-its-thai-config', save(devices([1], [3])), {
      as: THAILAND,
    });
    step(
      '307-country-team-listing-a-vietnam-offer-is-refused-before-any-write',
      save(devices([1, 10], [3])),
      { as: THAILAND },
    );
    step(
      '308-country-team-saving-vietnam-is-refused-after-the-offer-reads',
      save(devices([1], [3]), 'VN'),
      { as: THAILAND },
    );
    step(
      '309-region-with-no-markets-is-refused-at-the-first-offer',
      save(devices([1], [3])),
      { as: EMPTY_REGION },
    );
    step(
      '310-region-saves-the-config-of-its-first-country',
      save(devices([1], [3])),
      { as: REGION },
    );
    step(
      '311-country-team-saves-an-offer-known-only-by-its-country-name',
      save(devices([11], [11])),
      { as: THAILAND },
    );
  });

  describe('PUT /admin/top-brands: what the body may hold', () => {
    step(
      '320-an-entry-with-no-offer-id-is-refused',
      save({ brandsDesktop: [{ cashback: '' }] }),
    );
    step(
      '321-31-entries-are-refused',
      save({
        brands: Array.from({ length: 31 }, (_, i) => entry(i + 100)),
      }),
    );
    step(
      '322-a-brand-id-that-is-not-an-id-is-refused',
      save({ brandsDesktop: [entry(1, { brandId: 'brand-one' })] }),
    );
    step(
      '323-an-entry-with-no-cashback-is-refused',
      save({ brandsDesktop: [{ offerId: id(1) }] }),
    );
    step(
      '324-an-unknown-field-is-refused',
      save({ ...devices([1], [3]), colour: 'red' }),
    );
  });

  describe('PUT /admin/top-brands: which offers may be top brands', () => {
    step('330-a-disabled-offer-is-refused', save(devices([1, 4], [3])));
    step('331-an-offer-pending-review-is-refused', save(devices([1], [5])));
    step('332-a-rejected-offer-is-refused', save(devices([6], [3])));
    step(
      '333-a-padded-upper-case-pending-review-is-refused',
      save(devices([7], [3])),
    );
    step('334-an-unknown-offer-is-refused', save(devices([1, 99], [3])));
    step(
      '335-an-offer-id-that-is-not-an-id-fails-to-cast-before-any-read',
      save({ brandsDesktop: [{ offerId: 'offer-one', cashback: '' }] }),
    );
    step(
      '336-every-refused-offer-is-named-in-the-order-sent',
      save(devices([6, 1, 4], [5, 99])),
    );
  });

  describe('PUT /admin/top-brands: what a save stores', () => {
    step(
      '340-head-office-with-no-market-writes-the-first-config',
      save(devices([1, 3], [3])),
    );
    step(
      '341-head-office-with-no-market-writes-the-vietnam-config-when-it-is-first',
      save(devices([1, 3], [3])),
      { world: { topBrands: [CONFIG_VN, CONFIG_LEGACY, CONFIG_TH] } },
    );
    step(
      '342-head-office-with-no-config-inserts-one',
      save(devices([1, 3], [3])),
      { world: { topBrands: [] } },
    );
    step(
      '343-vietnam-writes-the-vietnam-config-past-other-configs-first',
      save(devices([2, 10], [10]), 'VN'),
    );
    step(
      '344-vietnam-with-no-vietnam-config-inserts-one-tagged-vietnam',
      save(devices([2], [2]), 'VN'),
      { world: { topBrands: [CONFIG_LEGACY, CONFIG_TH] } },
    );
    step(
      '345-head-office-market-that-is-not-a-code-writes-a-config-for-market-a',
      save(devices([1], [1]), 'Thailand'),
    );
    step(
      '346-the-legacy-list-alone-is-stored-for-both-devices',
      save({ brands: [entry(3), entry(1)] }),
    );
    step(
      '347-a-desktop-list-alone-clears-the-mobile-list',
      save({ brandsDesktop: [entry(1)] }),
    );
    step(
      '348-the-legacy-list-stands-in-for-a-missing-desktop-list',
      save({ brands: [entry(3)], brandsMobile: [entry(1)] }),
    );
    step(
      '349-repeated-and-padded-ids-are-stored-once-trimmed',
      save({
        brandsDesktop: [
          entry(1),
          { offerId: ` ${id(1)} `, cashback: '' },
          entry(3),
        ],
        brandsMobile: [{ offerId: '   ', cashback: '' }, entry(3)],
      }),
    );
    step(
      '350-sent-cashback-and-brand-ids-are-ignored-and-the-offers-brand-stored',
      save({
        brandsDesktop: [
          entry(1, { cashback: '50%', brandId: brandId(3).toHexString() }),
          entry(3, { cashback: '7%', brandId: brandId(3).toHexString() }),
        ],
        brandsMobile: [],
      }),
    );
    step(
      '351-listed-offers-are-flagged-and-only-flagged-unlisted-ones-cleared',
      save(devices([1], [3])),
    );
    step(
      '352-an-empty-save-clears-every-flagged-offer-and-no-unflagged-one',
      save(devices([], [])),
      {
        world: {
          offers: OFFERS.map((row) =>
            row._id === OFFERS[0]._id ? { ...row, extra_store: true } : row,
          ),
        },
      },
    );
    step(
      '353-an-already-flagged-listed-offer-is-written-again',
      save(devices([8], [8])),
    );
    step(
      '354-the-audit-names-a-brand-an-offer-or-nothing-for-a-missing-one',
      save(devices([1, 3], [3])),
      {
        world: {
          topBrands: [
            {
              ...CONFIG_LEGACY,
              brandsDesktop: [stored(2), stored(98)],
              brandsMobile: [stored(3)],
            },
          ],
        },
      },
    );
    step(
      '356-a-previous-entry-that-is-not-an-id-is-named-nothing-and-never-read',
      save(devices([1], [3])),
      {
        world: {
          topBrands: [
            {
              ...CONFIG_LEGACY,
              brandsDesktop: [
                stored(3),
                { offerId: 'legacy-offer', cashback: '' },
              ],
            },
          ],
        },
      },
    );
    step(
      '357-vietnam-saves-the-legacy-list-alone-past-other-configs-first',
      save({ brands: [entry(2), entry(10)] }, 'VN'),
    );
    step(
      '358-the-legacy-list-stands-in-for-a-missing-mobile-list',
      save({ brands: [entry(3)], brandsDesktop: [entry(1)] }),
    );
    step(
      '359-country-team-saving-vietnams-legacy-list-is-refused-after-the-offer-reads',
      save({ brands: [entry(1)] }, 'VN'),
      { as: THAILAND },
    );
    step(
      '360-the-legacy-list-alone-with-no-config-inserts-one',
      save({ brands: [entry(1)] }),
      { world: { topBrands: [] } },
    );
    it('361-an-offer-whose-brand-id-is-text-fails-the-audit-brand-read-cast-before-any-write', async () => {
      // PG DDL `offers_brand_id_objectid` forbids non-ObjectId `brand_id` ('legacy-brand').
      const offersTbl = `${app.getCtx().schema}.offers`;
      await expect(
        app
          .getCtx()
          .pool.query(
            `INSERT INTO ${offersTbl} (id, offer_id, merchant_id, offer_name, brand_id) VALUES ($1, 1, 1, 'x', 'legacy-brand')`,
            [offerId(12).toHexString()],
          ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'offers_brand_id_objectid',
      });
    });
    step(
      '362-a-body-that-is-a-list-is-refused-before-any-read',
      save([entry(3), entry(1)]),
    );
    step(
      '355-the-previous-lists-come-from-the-write-not-from-an-earlier-read',
      save(devices([1], [3])),
    );
  });

  describe('PUT /admin/top-brands: a store that fails', () => {
    step(
      '380-eligibility-read-fails-and-nothing-is-written',
      save(devices([1], [3])),
      {
        around: withInstalled(
          failOn(offers, 'find', 1, {
            bucket: 'curatedLists',
            portMethod: 'curatableOffers',
          }),
        ),
      },
    );
    step(
      '381-brand-id-read-fails-and-nothing-is-written',
      save(devices([1], [3])),
      {
        around: withInstalled(
          failOn(offers, 'find', 1, {
            bucket: 'topBrands',
            portMethod: 'offerBrandLinks',
          }),
        ),
      },
    );
    step(
      '382-audit-name-offer-read-fails-and-nothing-is-written',
      save(devices([1], [3])),
      {
        around: withInstalled(
          failOn(offers, 'find', 1, {
            bucket: 'topBrands',
            portMethod: 'activityOffers',
          }),
        ),
      },
    );
    step(
      '383-audit-name-brand-read-fails-and-nothing-is-written',
      save(devices([1], [3])),
      { around: withInstalled(failOn(brands, 'find', 1)) },
    );
    step(
      '384-config-write-fails-and-no-flag-or-audit-row-is-written',
      save(devices([1], [3])),
      { around: withInstalled(failOn(config, 'findOneAndUpdate', 1)) },
    );
    step(
      '385-first-flag-write-fails-after-the-config-write',
      save(devices([1], [3])),
      {
        around: withInstalled(
          failOn(offers, 'updateMany', 1, {
            bucket: 'topBrands',
            portMethod: 'mirrorTopBrandExtraStoreFlags',
          }),
        ),
      },
    );
    step(
      '386-second-flag-write-fails-after-the-first',
      save(devices([1], [3])),
      {
        around: withInstalled(
          failOn(offers, 'updateMany', 1, {
            bucket: 'topBrands',
            portMethod: 'mirrorTopBrandExtraStoreFlags',
          }),
        ),
      },
    );
    step(
      '387-the-only-flag-write-of-an-empty-save-fails',
      save(devices([], [])),
      {
        around: withInstalled(
          failOn(offers, 'updateMany', 1, {
            bucket: 'topBrands',
            portMethod: 'mirrorTopBrandExtraStoreFlags',
          }),
        ),
      },
    );
    step(
      '388-previous-list-offer-read-fails-after-every-write',
      save(devices([1], [3])),
      {
        around: withInstalled(
          failOn(offers, 'find', 2, {
            bucket: 'topBrands',
            portMethod: 'activityOffers',
          }),
        ),
      },
    );
    step(
      '389-previous-list-brand-read-fails-after-every-write',
      save(devices([1], [3])),
      { around: withInstalled(failOn(brands, 'find', 2)) },
    );
    step('390-audit-append-fails-after-every-write', save(devices([1], [3])), {
      around: withInstalled(failService(audit, 'append', 1)),
    });
    step(
      '391-legacy-list-config-write-fails-and-no-flag-or-audit-row-is-written',
      save({ brands: [entry(1)] }),
      { around: withInstalled(failOn(config, 'findOneAndUpdate', 1)) },
    );
  });
});
