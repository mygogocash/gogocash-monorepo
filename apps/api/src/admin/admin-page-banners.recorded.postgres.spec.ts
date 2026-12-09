import { CountriesService } from 'src/countries/countries.service';
import { ALL_BRAND_BANNER_MODEL } from 'src/offer/schemas/banner.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from 'src/offer/schemas/specific-page-banner.schema';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  RECORDING_ADMIN,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import { SEEDED_AT, bannerId } from './testing/merchandising-routes-app';
import {
  useAdminF7MerchandisingApp,
  withInstalled,
} from './admin-f7-merchandising.kit';

/**
 * #6402 Part 24b: what the root admin controller's page banner routes answer,
 * recorded on today's code before Part 27 moves the banner calls of
 * `admin.service.ts` behind the data-access layer:
 * - `POST /admin/banner-specific-page/:target` and its `GET`, for the three
 *   targets `all-brands`, `all-shops` and `product-discovery`;
 * - `POST /admin/banner-all-brand-page` and its `GET`, which are the
 *   `all-brands` target in Thailand.
 * They write the page banner model (three slots) and read the legacy
 * all-brand banner model as the `all-brands` fallback. The home banner routes
 * are in `admin-home-banners.recorded.mongo.spec.ts`.
 *
 * The app and the effects each step keeps are in
 * `testing/merchandising-routes-app.ts`. Every caller is the recording head
 * office Super Admin unless a step says otherwise.
 *
 * THE MARKETS. A non-Thai registered market writes and reads the row of that
 * target and market. Thailand is a ladder: the target's row named `TH`, else
 * its first row with no market, else (a write) an upsert of a row of that
 * target with no market. A page save stages its uploads and deletes the
 * images it replaces only after the write. For `all-brands` the legacy
 * all-brand row stands in for a missing page row, and its images are never
 * deleted.
 *
 * THE DECOYS. Each clause of a page filter (`target`, `market`) is pinned by a
 * row that differs in that clause alone, inserted FIRST: the same market on
 * another target, and the same target in another market or with no market.
 * The row names say what each differs in.
 *
 * THE UNIQUE INDEX. `{ target, market }` is sparse, but a compound sparse
 * index skips a row only when BOTH fields are missing, and every page row has
 * a target. So a stored row with `market: null` takes the target's one
 * untagged slot, the Thai ladder does not read it as untagged, and its upsert
 * meets a real duplicate key (step 318).
 *
 * #6860 (Fronk, 21 Nov 2026: "restrict writes after Part 27, reads stay
 * open"): a region saves only its own markets' page banners, and the
 * all-brands page, which takes no market, is Thailand's. Steps 340 to 342 and
 * 520 to 522 record the refusals; no step of #6859 here changed its answer.
 * The reads are unchanged.
 */
const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const SUPPORT = { role: 'support' };
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const EMPTY_REGION = { scope: { kind: 'region', regionIds: ['nowhere'] } };
/** #6860: regions without Thailand, each stored for its step by `inRegion`. */
const VIETNAM_REGION = { scope: { kind: 'region', regionIds: ['vn-only'] } };
const TWO_MARKET_REGION = { scope: { kind: 'region', regionIds: ['my-sg'] } };
const NO_SUBJECT = { sub: '', username: '' };
const CUSTOM = (permissions: string[]) => ({
  role: 'synthetic-custom-role',
  permissions,
});

const MEDIA = 'https://media.example.invalid';

/** A page banner row of `target`. Slot 3 is absent unless a step gives it. */
function pageRow(n: number, target: string, row: Row = {}): Row {
  return {
    _id: bannerId(100 + n),
    target,
    image_1: `${MEDIA}/banner-specific-page/seed-${n}-1.png`,
    image_2: `${MEDIA}/banner-specific-page/seed-${n}-2.png`,
    link_1: `https://shop.example.invalid/page-${n}/1`,
    link_2: 'wallet',
    link_kind_1: 'external',
    link_kind_2: 'app',
    enabled_1: true,
    enabled_2: false,
    start_date_1: '2026-10-01',
    end_date_1: '2026-10-31',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** A legacy all-brand banner row (no target, five slots). */
function legacyRow(n: number, row: Row = {}): Row {
  return {
    _id: bannerId(200 + n),
    image_1: `${MEDIA}/banner-all-brand/legacy-${n}-1.png`,
    image_2: `${MEDIA}/banner-all-brand/legacy-${n}-2.png`,
    image_4: `${MEDIA}/banner-all-brand/legacy-${n}-4.png`,
    link_1: `https://shop.example.invalid/legacy-${n}/1`,
    link_kind_1: 'external',
    enabled_1: true,
    // The legacy schedule window a save carries over.
    start_date: '2026-08-01',
    end_date: '2026-10-31',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** Rows named for their target and market. */
const SHOPS_VN = pageRow(1, 'all-shops', { market: 'VN' });
const SHOPS_TH = pageRow(2, 'all-shops', { market: 'TH' });
const SHOPS_UNTAGGED = pageRow(3, 'all-shops');
const DISCOVERY_VN = pageRow(4, 'product-discovery', { market: 'VN' });
const DISCOVERY_TH = pageRow(5, 'product-discovery', { market: 'TH' });
const DISCOVERY_UNTAGGED = pageRow(6, 'product-discovery');
const SHOPS_NULL = pageRow(7, 'all-shops', { market: null });
const BRANDS_TH = pageRow(8, 'all-brands', { market: 'TH' });
const BRANDS_UNTAGGED = pageRow(9, 'all-brands');
const BRANDS_VN = pageRow(10, 'all-brands', { market: 'VN' });
const SHOPS_TH_HIDDEN_SLOTS = pageRow(11, 'all-shops', {
  market: 'TH',
  image_4: `${MEDIA}/banner-specific-page/seed-11-4.png`,
  link_4: 'https://shop.example.invalid/page-11/4',
  enabled_4: true,
});
/** #6860: the Singapore rows a refused region save would have written. */
const SHOPS_SG = pageRow(20, 'all-shops', { market: 'SG' });
const DISCOVERY_SG = pageRow(21, 'product-discovery', { market: 'SG' });
const LEGACY = legacyRow(1);
const LEGACY_2 = legacyRow(2);

const query = (market?: string) =>
  market === undefined ? '' : `?market=${encodeURIComponent(market)}`;
const savePage = (
  target: string,
  body: Row,
  market?: string,
): RecordedRequest => ({
  method: 'POST',
  path: `/admin/banner-specific-page/${target}${query(market)}`,
  body,
});
const readPage = (target: string, market?: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/banner-specific-page/${target}${query(market)}`,
});
const saveAllBrand = (body: Row, market?: string): RecordedRequest => ({
  method: 'POST',
  path: `/admin/banner-all-brand-page${query(market)}`,
  body,
});
const readAllBrand = (market?: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/banner-all-brand-page${query(market)}`,
});

/** A multipart save with image files, as the banner page sends one. */
const BOUNDARY = 'SyntheticBoundary24b';
function multipart(
  path: string,
  fields: Record<string, string>,
  files: Array<{ field: string; name: string }>,
): RecordedRequest {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    parts.push(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
    );
  }
  for (const file of files) {
    parts.push(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: image/png\r\n\r\nsynthetic image bytes of ${file.name}\r\n`,
    );
  }
  return {
    method: 'POST',
    path,
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body: `${parts.join('')}--${BOUNDARY}--\r\n`,
  };
}

const LINK = { link_1: 'https://shop.example.invalid/new' };

describePg('admin page banner routes, recorded on real MongoDB', () => {
  const app = useAdminF7MerchandisingApp(
    'admin-page-banners',
    caller,
    () => ({
      pageBanners: [
        DISCOVERY_TH,
        SHOPS_VN,
        SHOPS_TH,
        SHOPS_UNTAGGED,
        BRANDS_TH,
      ],
      allBrandBanners: [LEGACY],
    }),
    { ignoreEtag: true },
  );
  const { step, failOn, failMedia, failService, inRegion } = app;
  const page = { name: SPECIFIC_PAGE_BANNER_MODEL };
  const legacy = { name: ALL_BRAND_BANNER_MODEL };
  const countries = CountriesService.prototype;
  const audit = AdminActivityService.prototype;

  describe('POST /admin/banner-specific-page/:target: who may save', () => {
    step('300-viewer-is-refused-before-any-read', savePage('all-shops', LINK), {
      as: VIEWER,
    });
    step(
      '301-support-saves-the-thai-shops-banner',
      savePage('all-shops', LINK),
      {
        as: SUPPORT,
      },
    );
    step(
      '302-custom-role-with-banner-manage-saves',
      savePage('all-shops', LINK),
      { as: CUSTOM(['banner:manage']) },
    );
    step(
      '303-custom-role-without-banner-manage-is-refused',
      savePage('all-shops', LINK),
      { as: CUSTOM(['brands:manage']) },
    );
    step(
      '304-country-team-is-refused-before-any-read',
      savePage('all-shops', LINK),
      { as: THAILAND },
    );
    step(
      '305-country-team-with-an-unknown-target-is-refused-for-its-scope-first',
      savePage('all-deals', LINK),
      { as: THAILAND },
    );
    step(
      '306-region-saves-the-thai-shops-banner',
      savePage('all-shops', LINK),
      {
        as: REGION,
      },
    );
    step('307-region-with-no-markets-is-refused', savePage('all-shops', LINK), {
      as: EMPTY_REGION,
    });
    step(
      '308-caller-with-no-subject-saves-with-no-audit-row',
      savePage('all-shops', LINK),
      { as: NO_SUBJECT },
    );
  });

  describe('POST /admin/banner-specific-page/:target: a region saves only its own markets (#6860)', () => {
    // Each refusal comes before any banner read (the legacy row's included),
    // image store call or audit row, and the row the save would have written
    // is stored.
    step(
      '340-region-outside-its-markets-is-refused-the-singapore-shops-banner',
      savePage('all-shops', LINK, 'SG'),
      {
        as: REGION,
        world: { pageBanners: [SHOPS_VN, SHOPS_TH, SHOPS_SG, SHOPS_UNTAGGED] },
      },
    );
    step(
      '341-region-with-a-lower-case-market-outside-it-is-refused-and-uploads-nothing',
      multipart(
        '/admin/banner-specific-page/product-discovery?market=sg',
        LINK,
        [{ field: 'image_1', name: 'refused.png' }],
      ),
      {
        as: REGION,
        world: { pageBanners: [DISCOVERY_TH, DISCOVERY_SG] },
      },
    );
    step(
      '342-region-without-thailand-and-no-market-is-refused-the-thai-all-brands-banner',
      savePage('all-brands', LINK),
      { as: VIETNAM_REGION, around: inRegion('vn-only', ['VN']) },
    );
  });

  describe('POST /admin/banner-specific-page/:target: which row a target and market write', () => {
    step(
      '310-an-unknown-target-is-refused-before-any-read',
      savePage('all-deals', LINK),
    );
    step(
      '311-unregistered-market-is-refused-before-any-banner-read',
      savePage('all-shops', LINK, 'XX'),
    );
    step(
      '312-vietnam-writes-the-vietnam-shops-row-past-rows-of-another-target-or-market-first',
      savePage('all-shops', LINK, 'VN'),
      {
        world: {
          pageBanners: [DISCOVERY_VN, SHOPS_TH, SHOPS_UNTAGGED, SHOPS_VN],
        },
      },
    );
    step(
      '313-vietnam-with-no-vietnam-shops-row-inserts-one',
      savePage('all-shops', LINK, 'VN'),
      { world: { pageBanners: [DISCOVERY_VN, SHOPS_TH, SHOPS_UNTAGGED] } },
    );
    step(
      '314-thailand-writes-the-shops-row-named-th-past-rows-of-another-target-or-market-first',
      savePage('all-shops', LINK, 'TH'),
      {
        world: {
          pageBanners: [DISCOVERY_TH, SHOPS_VN, SHOPS_UNTAGGED, SHOPS_TH],
        },
      },
    );
    step(
      '315-thailand-with-no-th-row-writes-the-untagged-shops-row-past-other-rows-first',
      savePage('all-shops', LINK),
      {
        world: { pageBanners: [DISCOVERY_UNTAGGED, SHOPS_VN, SHOPS_UNTAGGED] },
      },
    );
    step(
      '316-thailand-with-neither-inserts-an-untagged-shops-row-and-leaves-other-rows',
      savePage('all-shops', LINK),
      { world: { pageBanners: [DISCOVERY_UNTAGGED, SHOPS_VN] } },
    );
    step(
      '317-the-third-target-writes-its-own-row',
      savePage('product-discovery', LINK),
      { world: { pageBanners: [SHOPS_TH, DISCOVERY_TH] } },
    );
    step(
      '318-a-shops-row-with-market-null-makes-the-thai-upsert-meet-a-duplicate-key',
      multipart('/admin/banner-specific-page/all-shops', {}, [
        { field: 'image_1', name: 'synthetic-staged-1.png' },
      ]),
      { world: { pageBanners: [SHOPS_VN, SHOPS_NULL] } },
    );
  });

  describe('POST /admin/banner-specific-page/:target: what a save stores', () => {
    step(
      '320-a-fourth-slot-link-is-refused',
      savePage('all-shops', { link_4: 'https://shop.example.invalid/four' }),
    );
    step(
      '321-a-save-keeps-three-slots-and-leaves-stored-hidden-slots',
      savePage('all-shops', LINK),
      { world: { pageBanners: [SHOPS_TH_HIDDEN_SLOTS] } },
    );
    step(
      '322-an-upload-is-staged-and-the-replaced-image-deleted-after-the-write',
      multipart('/admin/banner-specific-page/all-shops', {}, [
        { field: 'image_1', name: 'synthetic-new-1.png' },
        { field: 'image_3', name: 'synthetic-new-3.png' },
      ]),
    );
    step(
      '323-a-cleared-image-is-deleted-after-the-write',
      savePage('all-shops', { clear_image_2: true }),
    );
    step(
      '324-a-failed-upload-deletes-the-images-staged-before-it-and-writes-nothing',
      multipart('/admin/banner-specific-page/all-shops', {}, [
        { field: 'image_1', name: 'synthetic-new-1.png' },
        { field: 'image_2', name: 'synthetic-new-2.png' },
      ]),
      { around: withInstalled(failMedia('upload', 2)) },
    );
    step(
      '325-a-failed-write-deletes-the-staged-images-and-keeps-the-old-ones',
      multipart('/admin/banner-specific-page/all-shops', {}, [
        { field: 'image_1', name: 'synthetic-new-1.png' },
      ]),
      { around: withInstalled(failOn(page, 'findOneAndUpdate', 1)) },
    );
    step(
      '326-a-failed-delete-of-a-replaced-image-still-answers-saved',
      multipart('/admin/banner-specific-page/all-shops', {}, [
        { field: 'image_1', name: 'synthetic-new-1.png' },
      ]),
      { around: withInstalled(failMedia('deleteStored', 1)) },
    );
    step(
      '327-vietnam-audit-names-the-target-and-market',
      savePage('all-shops', LINK, 'VN'),
    );
    step(
      '328-an-unchanged-save-writes-and-records-no-audit-row',
      savePage('all-shops', {
        link_1: 'https://shop.example.invalid/page-2/1',
      }),
    );
  });

  describe('POST /admin/banner-specific-page/all-brands: the legacy fallback', () => {
    step(
      '330-with-no-page-row-the-legacy-row-seeds-the-insert-and-keeps-its-images',
      multipart(
        '/admin/banner-specific-page/all-brands',
        { clear_image_2: 'true' },
        [{ field: 'image_1', name: 'synthetic-new-1.png' }],
      ),
      { world: { pageBanners: [SHOPS_UNTAGGED], allBrandBanners: [LEGACY] } },
    );
    step(
      '331-a-page-image-shared-with-the-legacy-row-is-not-deleted',
      multipart('/admin/banner-specific-page/all-brands', {}, [
        { field: 'image_1', name: 'synthetic-new-1.png' },
        { field: 'image_2', name: 'synthetic-new-2.png' },
      ]),
      {
        world: {
          pageBanners: [
            pageRow(12, 'all-brands', {
              market: 'TH',
              image_1: LEGACY.image_1,
            }),
          ],
          allBrandBanners: [LEGACY],
        },
      },
    );
    step(
      '332-a-legacy-image-in-a-hidden-slot-is-still-never-deleted',
      savePage('all-brands', { clear_image_1: true }),
      {
        world: {
          pageBanners: [
            pageRow(13, 'all-brands', {
              market: 'TH',
              image_1: LEGACY.image_4,
            }),
          ],
          allBrandBanners: [LEGACY],
        },
      },
    );
    step(
      '333-two-legacy-rows-the-first-inserted-stands-in',
      savePage('all-brands', LINK),
      { world: { pageBanners: [], allBrandBanners: [LEGACY_2, LEGACY] } },
    );
    step(
      '334-another-target-reads-no-legacy-row',
      savePage('all-shops', LINK),
      { world: { pageBanners: [], allBrandBanners: [LEGACY] } },
    );
  });

  describe('POST /admin/banner-specific-page/:target: a store or image store that fails', () => {
    step(
      '380-registry-read-fails-before-any-banner-read',
      savePage('all-shops', LINK),
      {
        around: withInstalled(failService(countries, 'listIso2Codes', 1)),
      },
    );
    step('381-th-row-read-fails', savePage('all-shops', LINK), {
      around: withInstalled(failOn(page, 'findOne', 1)),
    });
    step('382-untagged-row-read-fails', savePage('all-shops', LINK), {
      world: { pageBanners: [SHOPS_VN, SHOPS_UNTAGGED] },
      around: withInstalled(failOn(page, 'findOne', 2)),
    });
    step('383-stored-row-read-fails', savePage('all-shops', LINK), {
      around: withInstalled(failOn(page, 'findOne', 2)),
    });
    step('384-legacy-row-read-fails', savePage('all-brands', LINK), {
      around: withInstalled(failOn(legacy, 'findOne', 1)),
    });
    step(
      '385-first-upload-fails-and-nothing-is-staged-or-written',
      multipart('/admin/banner-specific-page/all-shops', {}, [
        { field: 'image_1', name: 'synthetic-new-1.png' },
      ]),
      { around: withInstalled(failMedia('upload', 1)) },
    );
    step(
      '386-audit-append-fails-after-the-write',
      savePage('all-shops', LINK),
      {
        around: withInstalled(failService(audit, 'append', 1)),
      },
    );
  });

  describe('GET /admin/banner-specific-page/:target', () => {
    step('400-viewer-reads-the-thai-shops-row', readPage('all-shops'), {
      as: VIEWER,
    });
    step(
      '401-country-team-reads-another-market-the-read-has-no-scope-check',
      readPage('all-shops', 'VN'),
      { as: THAILAND },
    );
    step(
      '402-an-unknown-target-is-refused-before-any-read',
      readPage('all-deals'),
    );
    step(
      '403-unregistered-market-is-refused-before-any-banner-read',
      readPage('all-shops', 'XX'),
    );
    step(
      '404-vietnam-reads-the-vietnam-shops-row-past-other-rows-first',
      readPage('all-shops', 'VN'),
      {
        world: {
          pageBanners: [DISCOVERY_VN, SHOPS_TH, SHOPS_UNTAGGED, SHOPS_VN],
        },
      },
    );
    step(
      '405-vietnam-with-no-vietnam-shops-row-answers-an-empty-body',
      readPage('all-shops', 'VN'),
      { world: { pageBanners: [DISCOVERY_VN, SHOPS_TH, SHOPS_UNTAGGED] } },
    );
    step(
      '406-thailand-reads-the-shops-row-named-th-past-other-rows-first',
      readPage('all-shops', 'TH'),
      {
        world: {
          pageBanners: [DISCOVERY_TH, SHOPS_VN, SHOPS_UNTAGGED, SHOPS_TH],
        },
      },
    );
    step(
      '407-thailand-with-no-th-row-reads-the-untagged-shops-row-past-other-rows-first',
      readPage('all-shops'),
      {
        world: { pageBanners: [DISCOVERY_UNTAGGED, SHOPS_VN, SHOPS_UNTAGGED] },
      },
    );
    step(
      '408-thailand-with-neither-answers-an-empty-body-and-reads-no-legacy-row',
      readPage('all-shops'),
      { world: { pageBanners: [DISCOVERY_UNTAGGED, SHOPS_VN, SHOPS_NULL] } },
    );
    step(
      '409-all-brands-with-no-page-row-reads-the-legacy-row',
      readPage('all-brands'),
      {
        world: {
          pageBanners: [SHOPS_UNTAGGED, BRANDS_VN],
          allBrandBanners: [LEGACY_2, LEGACY],
        },
      },
    );
    step(
      '410-all-brands-with-an-untagged-page-row-reads-no-legacy-row',
      readPage('all-brands'),
      { world: { pageBanners: [BRANDS_VN, BRANDS_UNTAGGED] } },
    );
    step(
      '411-all-brands-with-no-row-anywhere-answers-an-empty-body',
      readPage('all-brands'),
      { world: { pageBanners: [], allBrandBanners: [] } },
    );
    step(
      '412-vietnam-all-brands-with-no-row-answers-an-empty-body-and-reads-no-legacy-row',
      readPage('all-brands', 'VN'),
      { world: { pageBanners: [BRANDS_TH], allBrandBanners: [LEGACY] } },
    );
    step(
      '480-registry-read-fails-before-any-banner-read',
      readPage('all-shops'),
      {
        around: withInstalled(failService(countries, 'listIso2Codes', 1)),
      },
    );
    step('481-vietnam-read-fails', readPage('all-shops', 'VN'), {
      around: withInstalled(failOn(page, 'findOne', 1)),
    });
    step('482-th-row-read-fails', readPage('all-shops'), {
      around: withInstalled(failOn(page, 'findOne', 1)),
    });
    step('483-untagged-row-read-fails', readPage('all-shops'), {
      world: { pageBanners: [SHOPS_VN, SHOPS_UNTAGGED] },
      around: withInstalled(failOn(page, 'findOne', 2)),
    });
    step('484-legacy-row-read-fails', readPage('all-brands'), {
      world: { pageBanners: [], allBrandBanners: [LEGACY] },
      around: withInstalled(failOn(legacy, 'findOne', 1)),
    });
  });

  describe('POST /admin/banner-all-brand-page', () => {
    step('500-viewer-is-refused-before-any-read', saveAllBrand(LINK), {
      as: VIEWER,
    });
    step('501-support-saves', saveAllBrand(LINK), { as: SUPPORT });
    step('502-custom-role-with-banner-manage-saves', saveAllBrand(LINK), {
      as: CUSTOM(['banner:manage']),
    });
    step(
      '503-custom-role-without-banner-manage-is-refused',
      saveAllBrand(LINK),
      {
        as: CUSTOM(['brands:manage']),
      },
    );
    step('504-country-team-is-refused-before-any-read', saveAllBrand(LINK), {
      as: THAILAND,
    });
    step('505-region-saves', saveAllBrand(LINK), { as: REGION });
    step('506-region-with-no-markets-is-refused', saveAllBrand(LINK), {
      as: EMPTY_REGION,
    });
    step(
      '507-caller-with-no-subject-saves-with-no-audit-row',
      saveAllBrand(LINK),
      { as: NO_SUBJECT },
    );
    // #6860: the route takes no market, so it saves Thailand's row, and a
    // region without Thailand is refused before any banner read, a market in
    // the query or not.
    step(
      '520-region-without-thailand-is-refused-before-any-banner-read',
      saveAllBrand(LINK),
      { as: VIETNAM_REGION, around: inRegion('vn-only', ['VN']) },
    );
    step(
      '521-region-without-thailand-is-refused-with-its-own-market-in-the-query',
      saveAllBrand(LINK, 'VN'),
      {
        as: VIETNAM_REGION,
        around: inRegion('vn-only', ['VN']),
        world: { pageBanners: [BRANDS_VN, BRANDS_TH, BRANDS_UNTAGGED] },
      },
    );
    step(
      '522-region-of-two-markets-is-refused-and-uploads-nothing',
      multipart('/admin/banner-all-brand-page', LINK, [
        { field: 'image_1', name: 'refused.png' },
      ]),
      { as: TWO_MARKET_REGION, around: inRegion('my-sg', ['MY', 'SG']) },
    );
    step(
      '510-a-market-in-the-query-is-ignored-and-the-thai-row-written',
      saveAllBrand(LINK, 'VN'),
      { world: { pageBanners: [BRANDS_VN, BRANDS_TH] } },
    );
    step(
      '511-writes-the-all-brands-row-named-th-past-other-rows-first',
      saveAllBrand(LINK),
      {
        world: {
          pageBanners: [SHOPS_TH, BRANDS_VN, BRANDS_UNTAGGED, BRANDS_TH],
        },
      },
    );
    step(
      '512-with-no-th-row-writes-the-untagged-all-brands-row',
      saveAllBrand(LINK),
      { world: { pageBanners: [SHOPS_UNTAGGED, BRANDS_VN, BRANDS_UNTAGGED] } },
    );
    step(
      '513-with-neither-the-legacy-row-seeds-an-untagged-insert',
      saveAllBrand(LINK),
      { world: { pageBanners: [SHOPS_UNTAGGED], allBrandBanners: [LEGACY] } },
    );
    step(
      '514-with-no-row-anywhere-inserts-an-untagged-row-from-the-body',
      saveAllBrand(LINK),
      { world: { pageBanners: [], allBrandBanners: [] } },
    );
    step(
      '515-a-fourth-slot-link-is-accepted-and-not-stored',
      saveAllBrand({ link_4: 'https://shop.example.invalid/four', ...LINK }),
    );
    step(
      '516-a-fourth-slot-upload-is-accepted-and-never-uploaded',
      multipart('/admin/banner-all-brand-page', {}, [
        { field: 'image_4', name: 'synthetic-new-4.png' },
      ]),
    );
    step(
      '517-an-upload-is-staged-and-the-replaced-image-deleted-after-the-write',
      multipart('/admin/banner-all-brand-page', {}, [
        { field: 'image_2', name: 'synthetic-new-2.png' },
      ]),
    );
    step('580-registry-read-fails-before-any-banner-read', saveAllBrand(LINK), {
      around: withInstalled(failService(countries, 'listIso2Codes', 1)),
    });
    step('581-th-row-read-fails', saveAllBrand(LINK), {
      around: withInstalled(failOn(page, 'findOne', 1)),
    });
    step('582-untagged-row-read-fails', saveAllBrand(LINK), {
      world: { pageBanners: [BRANDS_VN, BRANDS_UNTAGGED] },
      around: withInstalled(failOn(page, 'findOne', 2)),
    });
    step('583-stored-row-read-fails', saveAllBrand(LINK), {
      around: withInstalled(failOn(page, 'findOne', 2)),
    });
    step('584-legacy-row-read-fails', saveAllBrand(LINK), {
      around: withInstalled(failOn(legacy, 'findOne', 1)),
    });
    step(
      '585-a-failed-write-deletes-the-staged-image',
      multipart('/admin/banner-all-brand-page', {}, [
        { field: 'image_1', name: 'synthetic-new-1.png' },
      ]),
      { around: withInstalled(failOn(page, 'findOneAndUpdate', 1)) },
    );
    step('586-audit-append-fails-after-the-write', saveAllBrand(LINK), {
      around: withInstalled(failService(audit, 'append', 1)),
    });
  });

  describe('GET /admin/banner-all-brand-page', () => {
    step('600-viewer-reads-the-all-brands-row-named-th', readAllBrand(), {
      as: VIEWER,
    });
    step('601-a-market-in-the-query-is-ignored', readAllBrand('VN'), {
      world: { pageBanners: [BRANDS_VN, BRANDS_TH] },
    });
    step(
      '602-with-no-th-row-reads-the-untagged-all-brands-row',
      readAllBrand(),
      {
        world: { pageBanners: [SHOPS_UNTAGGED, BRANDS_VN, BRANDS_UNTAGGED] },
      },
    );
    step('603-with-neither-reads-the-legacy-row', readAllBrand(), {
      world: { pageBanners: [SHOPS_UNTAGGED], allBrandBanners: [LEGACY] },
    });
    step('604-with-no-row-anywhere-answers-an-empty-body', readAllBrand(), {
      world: { pageBanners: [], allBrandBanners: [] },
    });
    step('680-registry-read-fails-before-any-banner-read', readAllBrand(), {
      around: withInstalled(failService(countries, 'listIso2Codes', 1)),
    });
    step('681-th-row-read-fails', readAllBrand(), {
      around: withInstalled(failOn(page, 'findOne', 1)),
    });
    step('682-untagged-row-read-fails', readAllBrand(), {
      world: { pageBanners: [BRANDS_VN, BRANDS_UNTAGGED] },
      around: withInstalled(failOn(page, 'findOne', 2)),
    });
    step('683-legacy-row-read-fails', readAllBrand(), {
      world: { pageBanners: [], allBrandBanners: [LEGACY] },
      around: withInstalled(failOn(legacy, 'findOne', 1)),
    });
  });
});
