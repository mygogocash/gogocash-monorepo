import { CountriesService } from 'src/countries/countries.service';
import { Banner } from 'src/offer/schemas/banner.schema';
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
 * #6402 Part 24b: what the root admin controller's banner routes answer,
 * recorded on today's code before Part 27 moves the banner calls of
 * `admin.service.ts` (three models: the home banners, the page banners and
 * the legacy all-brand banners) behind the data-access layer:
 * - `POST /admin/banner-home` and `GET /admin/banner-home`;
 * - `POST /admin/banner-specific-page/:target` and its `GET`;
 * - `POST /admin/banner-all-brand-page` and its `GET`.
 *
 * The app and the effects each step keeps are in
 * `testing/merchandising-routes-app.ts`. Every caller is the recording head
 * office Super Admin unless a step says otherwise.
 *
 * THE MARKETS. A non-Thai registered market writes and reads the row of that
 * market. Thailand (no market, an empty one, `TH`) is a ladder: the row named
 * `TH`, else the first row with no market, else (a write) an upsert of a row
 * with no market. The registered markets are the country registry's, seeded
 * at boot from the compiled ISO list, so `XX` is not one.
 *
 * THE DECOYS. A write or read filter's clause is pinned by a row that differs
 * from the wanted row in that clause alone, inserted FIRST, so a filter that
 * lost the clause meets it before the wanted row (`findOne` and
 * `findOneAndUpdate` take the first match in natural order). The row names
 * say what each differs in.
 *
 * #6860 (Fronk, 21 Nov 2026: "restrict writes after Part 27, reads stay
 * open"): a region saves only its own markets' banners. One step of #6859
 * changed its answer on purpose, step 106 (it kept its name, so its diff is
 * that one file), and steps 160 to 163 record more refusals. The reads are
 * unchanged.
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

/** A home banner row. Slots 3 to 5 are absent unless a step gives them. */
function homeRow(n: number, row: Row = {}): Row {
  return {
    _id: bannerId(n),
    image_1: `${MEDIA}/banner-home/seed-${n}-1.png`,
    image_2: `${MEDIA}/banner-home/seed-${n}-2.png`,
    link_1: `https://shop.example.invalid/home-${n}/1`,
    link_2: 'wallet',
    link_kind_1: 'external',
    link_kind_2: 'app',
    enabled_1: true,
    enabled_2: false,
    start_date_1: '2026-10-01',
    end_date_1: '2026-10-31',
    start_date: '2026-09-01',
    end_date: '2026-10-31',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** Rows named for the clause they differ in from the wanted row. */
const HOME_VN = homeRow(1, { market: 'VN' });
const HOME_TH = homeRow(2, { market: 'TH' });
const HOME_UNTAGGED = homeRow(3);
const HOME_SG = homeRow(4, { market: 'SG' });
const HOME_NULL = homeRow(5, { market: null });
const HOME_UNTAGGED_2 = homeRow(6);

const query = (market?: string) =>
  market === undefined ? '' : `?market=${encodeURIComponent(market)}`;

const saveHome = (body: Row, market?: string): RecordedRequest => ({
  method: 'POST',
  path: `/admin/banner-home${query(market)}`,
  body,
});
const readHome = (market?: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/banner-home${query(market)}`,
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

describePg('admin banner routes, recorded on real MongoDB', () => {
  const app = useAdminF7MerchandisingApp(
    'admin-home-banners',
    caller,
    () => ({
      banners: [HOME_VN, HOME_TH, HOME_UNTAGGED],
    }),
    { ignoreEtag: true },
  );
  const { step, failOn, failMedia, failService, inRegion } = app;
  const homeBanner = { name: Banner.name };
  const countries = CountriesService.prototype;
  const audit = AdminActivityService.prototype;

  describe('POST /admin/banner-home: who may save', () => {
    step(
      '100-viewer-is-refused-before-any-read',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      {
        as: VIEWER,
      },
    );
    step(
      '101-support-saves-the-thai-banner',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      {
        as: SUPPORT,
      },
    );
    step(
      '102-custom-role-with-banner-manage-saves',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { as: CUSTOM(['banner:manage']) },
    );
    step(
      '103-custom-role-without-banner-manage-is-refused',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { as: CUSTOM(['brands:manage']) },
    );
    step(
      '104-country-team-is-refused-before-any-read',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { as: THAILAND },
    );
    step(
      '105-region-saves-the-thai-banner',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { as: REGION },
    );
    // #6860 changed this step's answer on purpose: Singapore is not one of
    // the `sea` region's markets, so the save is refused (403) before any
    // banner read, and the Singapore row stays as stored. The name is
    // #6859's, kept so that the changed answer is this one file's diff.
    step(
      '106-region-outside-its-markets-saves-the-singapore-banner',
      saveHome({ link_1: 'https://shop.example.invalid/new' }, 'SG'),
      { as: REGION, world: { banners: [HOME_TH, HOME_SG] } },
    );
    step(
      '107-region-with-no-markets-is-refused',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { as: EMPTY_REGION },
    );
    step(
      '108-caller-with-no-subject-saves-with-no-audit-row',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { as: NO_SUBJECT },
    );
    step(
      '109-country-team-with-an-unregistered-market-is-refused-for-its-scope-first',
      saveHome({ link_1: 'https://shop.example.invalid/new' }, 'XX'),
      { as: THAILAND },
    );
  });

  describe('POST /admin/banner-home: a region saves only its own markets (#6860)', () => {
    // Each refusal comes before any banner read, image store call or audit
    // row, and the row the save would have written is stored.
    step(
      '160-region-without-thailand-and-no-market-is-refused-before-any-banner-read',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { as: VIETNAM_REGION, around: inRegion('vn-only', ['VN']) },
    );
    step(
      '161-region-without-thailand-and-an-empty-market-is-refused',
      saveHome({ link_1: 'https://shop.example.invalid/new' }, ''),
      { as: VIETNAM_REGION, around: inRegion('vn-only', ['VN']) },
    );
    step(
      '162-region-with-a-lower-case-market-outside-it-is-refused-and-uploads-nothing',
      multipart(
        '/admin/banner-home?market=sg',
        { link_1: 'https://shop.example.invalid/new' },
        [{ field: 'image_1', name: 'refused.png' }],
      ),
      { as: REGION, world: { banners: [HOME_TH, HOME_SG] } },
    );
    step(
      '163-region-of-two-markets-naming-thailand-is-refused',
      saveHome({ link_1: 'https://shop.example.invalid/new' }, 'TH'),
      { as: TWO_MARKET_REGION, around: inRegion('my-sg', ['MY', 'SG']) },
    );
  });

  describe('POST /admin/banner-home: which row a market writes', () => {
    step(
      '110-unregistered-market-is-refused-before-any-banner-read',
      saveHome({ link_1: 'x' }, 'XX'),
    );
    step(
      '111-market-that-is-not-a-code-is-refused',
      saveHome({ link_1: 'x' }, 'Thailand'),
    );
    step(
      '112-vietnam-writes-the-vietnam-row-past-thai-and-untagged-rows-first',
      saveHome({ link_1: 'https://shop.example.invalid/vn' }, 'VN'),
      { world: { banners: [HOME_TH, HOME_UNTAGGED, HOME_SG, HOME_VN] } },
    );
    step(
      '113-vietnam-with-no-vietnam-row-inserts-one-tagged-vietnam',
      saveHome({ link_1: 'https://shop.example.invalid/vn' }, 'VN'),
      { world: { banners: [HOME_TH, HOME_UNTAGGED, HOME_SG] } },
    );
    step(
      '114-lower-case-vn-writes-the-vietnam-row',
      saveHome({ link_1: 'https://shop.example.invalid/vn' }, 'vn'),
      { world: { banners: [HOME_TH, HOME_VN] } },
    );
    step(
      '115-thailand-writes-the-row-named-th-by-its-id-past-a-vietnam-row-first',
      saveHome({ link_1: 'https://shop.example.invalid/th' }, 'TH'),
      { world: { banners: [HOME_VN, HOME_UNTAGGED, HOME_TH] } },
    );
    step(
      '116-no-market-writes-the-row-named-th',
      saveHome({ link_1: 'https://shop.example.invalid/th' }),
      { world: { banners: [HOME_VN, HOME_UNTAGGED, HOME_TH] } },
    );
    step(
      '117-empty-market-writes-the-row-named-th',
      saveHome({ link_1: 'https://shop.example.invalid/th' }, ''),
      { world: { banners: [HOME_VN, HOME_UNTAGGED, HOME_TH] } },
    );
    step(
      '118-thailand-with-no-th-row-writes-the-untagged-row-by-its-id-past-a-vietnam-row-first',
      saveHome({ link_1: 'https://shop.example.invalid/th' }),
      { world: { banners: [HOME_VN, HOME_UNTAGGED] } },
    );
    step(
      '119-thailand-with-neither-inserts-an-untagged-row-and-leaves-vietnam',
      saveHome({ link_1: 'https://shop.example.invalid/th' }),
      { world: { banners: [HOME_VN] } },
    );
    step(
      '120-a-row-with-market-null-is-not-untagged-so-thailand-inserts-another',
      saveHome({ link_1: 'https://shop.example.invalid/th' }),
      { world: { banners: [HOME_VN, HOME_NULL] } },
    );
    step(
      '121-two-untagged-rows-thailand-writes-the-first-inserted',
      saveHome({ link_1: 'https://shop.example.invalid/th' }),
      { world: { banners: [HOME_VN, HOME_UNTAGGED_2, HOME_UNTAGGED] } },
    );
  });

  describe('POST /admin/banner-home: what a save stores', () => {
    step(
      '130-a-link-alone-keeps-every-other-stored-slot',
      saveHome({ link_1: 'https://shop.example.invalid/changed' }),
    );
    step(
      '131-an-app-kind-with-a-known-destination-is-stored',
      saveHome({ link_3: 'quest', link_kind_3: 'app' }),
    );
    step(
      '132-an-app-kind-with-a-url-is-refused',
      saveHome({
        link_3: 'https://shop.example.invalid/x',
        link_kind_3: 'app',
      }),
    );
    step(
      '133-an-unknown-link-kind-is-refused',
      saveHome({ link_kind_1: 'deep' }),
    );
    step(
      '134-relinking-an-app-slot-to-a-url-falls-back-to-external',
      saveHome({ link_2: 'https://shop.example.invalid/was-wallet' }),
    );
    step(
      '135-an-empty-link-kind-keeps-the-stored-kind',
      saveHome({ link_2: 'shop:synthetic-1', link_kind_2: '' }),
    );
    step('136-a-null-link-keeps-the-stored-link', saveHome({ link_1: null }));
    step('137-an-empty-link-clears-the-stored-link', saveHome({ link_1: '' }));
    step(
      '138-enabled-flags-are-read-as-booleans-and-an-unreadable-one-keeps-the-stored-flag',
      saveHome({ enabled_1: false, enabled_2: 'maybe', enabled_3: 'true' }),
    );
    step(
      '139-slot-dates-are-stored-and-unsent-ones-kept',
      saveHome({ start_date_3: '2026-10-05', end_date_3: '2026-10-20' }),
    );
    step(
      '140-a-slot-date-that-is-not-text-is-refused',
      saveHome({ start_date_1: 20261005 }),
    );
    step(
      '141-a-link-of-2049-characters-is-refused',
      saveHome({
        link_1: `https://shop.example.invalid/${'x'.repeat(2049 - 29)}`,
      }),
    );
    step(
      '142-a-partner-tracking-link-is-refused',
      saveHome({ link_1: 'https://invol.co/synthetic-tracking' }),
    );
    step('143-an-unknown-field-is-refused', saveHome({ colour: 'red' }));
    step(
      '144-clearing-a-stored-image-deletes-it-before-the-write',
      saveHome({ clear_image_1: true }),
    );
    step(
      '145-clearing-an-empty-slot-deletes-nothing',
      saveHome({ clear_image_3: true }),
    );
    step(
      '146-an-uploaded-image-replaces-the-stored-one-and-fills-an-empty-slot',
      multipart(
        '/admin/banner-home',
        { link_3: 'https://shop.example.invalid/three' },
        [
          { field: 'image_1', name: 'synthetic-new-1.png' },
          { field: 'image_3', name: 'synthetic-new-3.png' },
        ],
      ),
    );
    step(
      '147-a-clear-beside-an-upload-on-one-slot-clears-and-uploads-nothing',
      multipart('/admin/banner-home', { clear_image_1: 'true' }, [
        { field: 'image_1', name: 'synthetic-new-1.png' },
      ]),
    );
    step(
      '148-a-file-under-an-unknown-field-is-refused-before-any-read',
      multipart('/admin/banner-home', {}, [
        { field: 'image_6', name: 'synthetic-6.png' },
      ]),
    );
    step(
      '149-an-empty-save-writes-the-stored-values-and-no-audit-row',
      saveHome({}),
    );
    step(
      '150-a-save-on-an-unchanged-row-writes-and-records-no-audit-row',
      saveHome({ link_1: 'https://shop.example.invalid/home-2/1' }),
    );
    step(
      '151-every-slot-flag-and-date-sent-is-stored',
      saveHome({
        enabled_1: false,
        enabled_2: true,
        enabled_3: true,
        enabled_4: true,
        enabled_5: false,
        start_date_1: '2026-10-01',
        start_date_2: '2026-10-02',
        start_date_3: '2026-10-03',
        start_date_4: '2026-10-04',
        start_date_5: '2026-10-05',
        end_date_1: '2026-10-21',
        end_date_2: '2026-10-22',
        end_date_3: '2026-10-23',
        end_date_4: '2026-10-24',
        end_date_5: '2026-10-25',
      }),
    );
  });

  describe('POST /admin/banner-home: a store or image store that fails', () => {
    step(
      '180-first-registry-read-fails-before-any-banner-read',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { around: withInstalled(failService(countries, 'listIso2Codes', 1)) },
    );
    step(
      '181-second-registry-read-fails-before-any-banner-read',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { around: withInstalled(failService(countries, 'listIso2Codes', 2)) },
    );
    step(
      '182-th-row-read-fails-and-nothing-is-written',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { around: withInstalled(failOn(homeBanner, 'findOne', 1)) },
    );
    step(
      '183-untagged-row-read-fails-and-nothing-is-written',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      {
        world: { banners: [HOME_VN, HOME_UNTAGGED] },
        around: withInstalled(failOn(homeBanner, 'findOne', 2)),
      },
    );
    step(
      '184-stored-row-read-fails-and-nothing-is-written',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { around: withInstalled(failOn(homeBanner, 'findOne', 2)) },
    );
    step(
      '185-vietnam-stored-row-read-fails-and-nothing-is-written',
      saveHome({ link_1: 'https://shop.example.invalid/vn' }, 'VN'),
      { around: withInstalled(failOn(homeBanner, 'findOne', 1)) },
    );
    step(
      '186-image-store-replace-fails-and-nothing-is-written',
      multipart('/admin/banner-home', {}, [
        { field: 'image_1', name: 'synthetic-new-1.png' },
      ]),
      { around: withInstalled(failMedia('replace', 1)) },
    );
    step(
      '187-image-store-delete-of-a-cleared-image-fails-and-nothing-is-written',
      saveHome({ clear_image_1: true }),
      { around: withInstalled(failMedia('deleteStored', 1)) },
    );
    step(
      '188-banner-write-fails-and-no-audit-row-is-written',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { around: withInstalled(failOn(homeBanner, 'findOneAndUpdate', 1)) },
    );
    step(
      '189-audit-append-fails-after-the-banner-write',
      saveHome({ link_1: 'https://shop.example.invalid/new' }),
      { around: withInstalled(failService(audit, 'append', 1)) },
    );
  });

  describe('GET /admin/banner-home', () => {
    step('200-viewer-reads-the-row-named-th', readHome(), { as: VIEWER });
    step(
      '201-country-team-reads-it-too-the-read-has-no-scope-check',
      readHome('VN'),
      {
        as: THAILAND,
      },
    );
    step(
      '202-custom-role-is-refused-the-read-names-no-permission',
      readHome(),
      {
        as: CUSTOM(['brands:manage']),
      },
    );
    step(
      '203-vietnam-reads-the-vietnam-row-past-other-rows-first',
      readHome('VN'),
      {
        world: { banners: [HOME_TH, HOME_UNTAGGED, HOME_SG, HOME_VN] },
      },
    );
    step(
      '204-vietnam-with-no-vietnam-row-answers-an-empty-body',
      readHome('VN'),
      {
        world: { banners: [HOME_TH, HOME_UNTAGGED, HOME_SG] },
      },
    );
    step(
      '205-thailand-reads-the-row-named-th-past-a-vietnam-row-first',
      readHome('TH'),
      {
        world: { banners: [HOME_VN, HOME_UNTAGGED, HOME_TH] },
      },
    );
    step('206-lower-case-th-reads-the-row-named-th', readHome('th'), {
      world: { banners: [HOME_VN, HOME_UNTAGGED, HOME_TH] },
    });
    step(
      '207-thailand-with-no-th-row-reads-the-untagged-row-past-a-vietnam-row-first',
      readHome(),
      {
        world: { banners: [HOME_VN, HOME_UNTAGGED] },
      },
    );
    step('208-thailand-with-neither-answers-an-empty-body', readHome(), {
      world: { banners: [HOME_VN, HOME_NULL] },
    });
    step('209-two-untagged-rows-reads-the-first-inserted', readHome(), {
      world: { banners: [HOME_VN, HOME_UNTAGGED_2, HOME_UNTAGGED] },
    });
    step(
      '210-unregistered-market-is-refused-before-any-banner-read',
      readHome('XX'),
    );
    step('280-registry-read-fails-before-any-banner-read', readHome(), {
      around: withInstalled(failService(countries, 'listIso2Codes', 1)),
    });
    step('281-vietnam-read-fails', readHome('VN'), {
      around: withInstalled(failOn(homeBanner, 'findOne', 1)),
    });
    step('282-th-row-read-fails', readHome(), {
      around: withInstalled(failOn(homeBanner, 'findOne', 1)),
    });
    step('283-untagged-row-read-fails', readHome(), {
      world: { banners: [HOME_VN, HOME_UNTAGGED] },
      around: withInstalled(failOn(homeBanner, 'findOne', 2)),
    });
  });
});
