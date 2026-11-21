import mongoose from 'mongoose';

import { LandingRailConfig } from 'src/offer/schemas/landing-rail-config.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  RECORDING_ADMIN,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import {
  SEEDED_AT,
  brandId,
  configId,
  offerId,
  offerRow,
  useMerchandisingApp,
  withInstalled,
} from './testing/merchandising-routes-app';

/**
 * #6402 Part 24b: what the root admin controller's landing rail routes
 * answer, recorded on today's code before Part 27 moves the landing rail calls
 * of `admin.service.ts` (`getLandingRails`, `saveLandingRails`) behind the
 * data-access layer: `GET /admin/landing-rails` and `PUT /admin/landing-rails`.
 *
 * The app and the effects each step keeps are in
 * `testing/merchandising-routes-app.ts`. Every caller is the recording head
 * office Super Admin unless a step says otherwise.
 *
 * THE MARKET. Head office with no market reads EVERY stored rail, whatever its
 * market, deletes every rail whose id it does not send (in every market) and
 * writes each rail it sends by its id alone. That write takes the first rail
 * with the id in the order of the unique `{ railId, market }` index, not in
 * stored order: a rail with no market, then Thailand's, then Vietnam's (steps
 * 341, 347, 348). Head office with a market, a country team and a
 * region read, delete and write the rails of one market. A country team or a
 * region with no market takes the first of its countries; a market outside
 * its countries reads nothing and refuses a save before any read.
 *
 * THE DECOYS. Each clause of the delete and of the rail write is pinned by a
 * rail that differs in that clause alone: a rail of another market with an id
 * the save keeps or sends (inserted FIRST), and a rail of the market with an
 * id the save does not send.
 *
 * ONE STAND-IN. No sequence of requests makes the rail write meet a
 * duplicate key on its own: the write's filter matches any row its insert
 * would collide with. Steps 350 and 351 make the write's command fail with a
 * store error, one carrying the duplicate-key code 11000, to record the
 * catch that turns it into a 400 and lets every other error through.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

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
const entry = (n: number) => ({ offerId: id(n), cashback: '' });
const stored = (n: number) => ({ offerId: id(n), cashback: '9%' });

/** A row without the listed keys (a stored row that never had them). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/**
 * The offers: 1 and 3 are live Thai offers, 2 a live Vietnamese one, 4 is
 * disabled.
 */
const OFFERS: Row[] = [
  offerRow(1, { brand_id: brandId(1), commission_store: 4 }),
  offerRow(2, { commission_store: 3, countries_iso: ['VN'] }),
  offerRow(3, { commission_store: 2 }),
  offerRow(4, { disabled: true }),
];

function rail(n: number, railId: string, row: Row = {}): Row {
  return {
    _id: configId(10 + n),
    railId,
    title: `Synthetic Rail ${n}`,
    emoji: '',
    link: `/synthetic/${n}`,
    cardVariant: 'brandLogoBadge',
    position: n,
    enabled: true,
    brands: [stored(1)],
    brandsDesktop: [stored(1)],
    brandsMobile: [stored(3)],
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** Rails named for their market and id. */
const TH_TRENDING = rail(1, 'trending', { market: 'TH', position: 0 });
const TH_TRAVEL = rail(2, 'travel', { market: 'TH', position: 1 });
const TH_MAKEUP = rail(3, 'makeup', { market: 'TH', position: 2 });
const VN_TRENDING = rail(4, 'trending', {
  market: 'VN',
  position: 0,
  brands: [stored(2)],
  brandsDesktop: [stored(2)],
  brandsMobile: [stored(2)],
});
const VN_TRAVEL = rail(5, 'travel', {
  market: 'VN',
  position: 1,
  brands: [stored(2)],
  brandsDesktop: [stored(2)],
  brandsMobile: [stored(2)],
});
const VN_MAKEUP = rail(12, 'makeup', {
  market: 'VN',
  position: 2,
  brands: [stored(2)],
  brandsDesktop: [stored(2)],
  brandsMobile: [stored(2)],
});

const query = (market?: string) =>
  market === undefined ? '' : `?market=${encodeURIComponent(market)}`;
const read = (market?: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/landing-rails${query(market)}`,
});
const save = (body: unknown, market?: string): RecordedRequest => ({
  method: 'PUT',
  path: `/admin/landing-rails${query(market)}`,
  body,
});
/** One rail as the admin panel sends it. */
const sent = (railId: string, more: Row = {}): Row => ({
  railId,
  title: `Sent ${railId}`,
  link: `/sent/${railId}`,
  position: 0,
  enabled: true,
  brandsDesktop: [entry(1)],
  brandsMobile: [entry(3)],
  ...more,
});

describeLocalMongo(
  'admin landing rail routes, recorded on real MongoDB',
  () => {
    const app = useMerchandisingApp(
      'admin-landing-rails',
      baseMongoUri!,
      caller,
      () => ({
        offers: OFFERS,
        rails: [TH_TRENDING, TH_TRAVEL, TH_MAKEUP, VN_TRENDING],
      }),
    );
    const { step, failOn, failService } = app;
    const rails = { name: LandingRailConfig.name };
    const offers = { name: Offer.name };
    const audit = AdminActivityService.prototype;

    describe('GET /admin/landing-rails', () => {
      step(
        '100-viewer-with-no-market-reads-every-rail-of-every-market',
        read(),
        { as: VIEWER },
      );
      step('101-custom-role-is-refused-the-read-names-no-permission', read(), {
        as: CUSTOM(['banner:manage']),
      });
      step('102-vietnam-reads-only-the-vietnam-rails', read('VN'), {
        world: { rails: [TH_TRENDING, VN_TRAVEL, TH_TRAVEL, VN_TRENDING] },
      });
      step('103-country-team-with-no-market-reads-its-thai-rails', read(), {
        as: THAILAND,
      });
      step(
        '104-country-team-asking-for-vietnam-reads-nothing-and-sends-no-command',
        read('VN'),
        { as: THAILAND },
      );
      step('105-region-with-no-markets-reads-nothing', read(), {
        as: EMPTY_REGION,
      });
      step(
        '106-rails-sort-by-position-then-id-whatever-the-stored-order',
        read('TH'),
        {
          world: {
            rails: [
              rail(6, 'zeta', { market: 'TH', position: 1 }),
              rail(7, 'alpha', { market: 'TH', position: 1 }),
              rail(8, 'first', { market: 'TH', position: -1 }),
            ],
          },
        },
      );
      step('107-a-rail-missing-its-fields-reads-the-defaults', read('TH'), {
        world: {
          rails: [
            without(
              rail(9, 'Bare Rail!', { market: 'TH' }),
              'title',
              'emoji',
              'link',
              'cardVariant',
              'position',
              'enabled',
              'brandsDesktop',
              'brandsMobile',
            ),
            rail(10, 'hidden', { market: 'TH', enabled: 'no', position: 'x' }),
          ],
        },
      });
      step(
        '108-a-rail-naming-a-missing-offer-shows-it-with-no-cashback',
        read('TH'),
        {
          world: {
            rails: [
              rail(11, 'gone', {
                market: 'TH',
                brandsDesktop: [stored(99), stored(1)],
                brandsMobile: [stored(99)],
              }),
            ],
          },
        },
      );
      step('109-no-rails-answers-empty-lists-and-reads-no-offer', read(), {
        world: { rails: [] },
      });
      step(
        '110-a-rail-entry-that-is-not-an-id-fails-the-offer-read-cast',
        read('TH'),
        {
          world: {
            rails: [
              rail(14, 'legacy', {
                market: 'TH',
                brandsDesktop: [
                  stored(1),
                  { offerId: 'legacy-offer', cashback: '' },
                ],
              }),
            ],
          },
        },
      );
      step('180-rail-read-fails', read(), {
        around: withInstalled(failOn(rails, 'find', 1)),
      });
      step('181-offer-read-fails', read(), {
        around: withInstalled(failOn(offers, 'find', 1)),
      });
      step('182-vietnam-rail-read-fails', read('VN'), {
        around: withInstalled(failOn(rails, 'find', 1)),
      });
    });

    describe('PUT /admin/landing-rails: who may save', () => {
      const body = { rails: [sent('trending')] };
      step('300-viewer-is-refused-before-any-read', save(body), { as: VIEWER });
      step('301-support-is-refused-before-any-read', save(body), {
        as: SUPPORT,
      });
      step('302-approver-saves', save(body), { as: APPROVER });
      step('303-custom-role-with-brands-manage-saves', save(body), {
        as: CUSTOM(['brands:manage']),
      });
      step('304-custom-role-without-brands-manage-is-refused', save(body), {
        as: CUSTOM(['banner:manage']),
      });
      step(
        '305-caller-with-no-subject-is-refused-before-any-read',
        save(body),
        { as: NO_SUBJECT },
      );
      step('306-country-team-saves-its-thai-rails', save(body), {
        as: THAILAND,
      });
      step(
        '307-country-team-listing-a-vietnam-offer-is-refused-before-any-write',
        save({ rails: [sent('trending', { brandsDesktop: [entry(2)] })] }),
        { as: THAILAND },
      );
      step(
        '308-country-team-saving-vietnam-is-refused-before-any-read',
        save(body, 'VN'),
        { as: THAILAND },
      );
      step(
        '309-region-with-no-markets-is-refused-before-any-read',
        save(body),
        { as: EMPTY_REGION },
      );
      step('310-region-saves-the-rails-of-its-first-country', save(body), {
        as: REGION,
      });
    });

    describe('PUT /admin/landing-rails: what the body may hold', () => {
      step('320-a-body-with-no-rails-is-refused', save({}));
      step(
        '321-13-rails-are-refused',
        save({
          rails: Array.from({ length: 13 }, (_, i) => sent(`rail-${i}`)),
        }),
      );
      step(
        '322-a-rail-with-no-id-is-refused',
        save({ rails: [without(sent('trending'), 'railId')] }),
      );
      step(
        '323-a-rail-with-an-empty-id-is-refused',
        save({ rails: [sent('')] }),
      );
      step(
        '324-a-position-that-is-not-a-number-is-refused',
        save({ rails: [sent('trending', { position: '1' })] }),
      );
      step(
        '325-an-enabled-flag-that-is-not-a-boolean-is-refused',
        save({ rails: [sent('trending', { enabled: 'yes' })] }),
      );
      step(
        '326-a-partner-tracking-link-is-refused',
        save({
          rails: [
            sent('trending', { link: 'https://invol.co/synthetic-rail' }),
          ],
        }),
      );
      step(
        '327-an-unknown-rail-field-is-refused',
        save({ rails: [sent('trending', { colour: 'red' })] }),
      );
      step(
        '328-31-offers-in-a-rail-are-refused',
        save({
          rails: [
            sent('trending', {
              brandsDesktop: Array.from({ length: 31 }, (_, i) =>
                entry(i + 100),
              ),
            }),
          ],
        }),
      );
    });

    describe('PUT /admin/landing-rails: what a save stores', () => {
      step(
        '330-a-disabled-offer-is-refused-and-nothing-is-written',
        save({ rails: [sent('trending', { brandsMobile: [entry(4)] })] }),
      );
      step(
        '331-ids-are-slugged-a-repeat-dropped-a-blank-dropped-and-rails-sorted',
        save({
          rails: [
            sent('Travel Deals!', { position: 2 }),
            sent('trending', { position: 1 }),
            sent('travel-deals', { position: 0, title: 'A repeat' }),
            sent('!!!', { position: 0 }),
          ],
        }),
        { world: { rails: [] } },
      );
      step(
        '332-a-rail-with-the-legacy-list-alone-stores-it-for-both-devices',
        save({
          rails: [
            {
              railId: 'trending',
              brands: [entry(3), entry(1)],
            },
          ],
        }),
        { world: { rails: [] } },
      );
      step(
        '340-head-office-with-no-market-deletes-unsent-rails-of-every-market',
        save({ rails: [sent('trending'), sent('travel', { position: 1 })] }),
        {
          world: {
            rails: [VN_TRAVEL, TH_TRAVEL, TH_MAKEUP, VN_MAKEUP, VN_TRENDING],
          },
        },
      );
      step(
        '341-head-office-with-no-market-writes-the-thai-rail-of-an-id-before-the-vietnam-one-whatever-the-stored-order',
        save({ rails: [sent('trending')] }),
        { world: { rails: [VN_TRENDING, TH_TRENDING] } },
      );
      step(
        '347-head-office-with-no-market-writes-a-vietnam-rail-when-no-other-rail-has-the-id',
        save({ rails: [sent('trending')] }),
        { world: { rails: [VN_TRENDING] } },
      );
      step(
        '348-head-office-with-no-market-writes-an-untagged-rail-of-the-id-first',
        save({ rails: [sent('trending')] }),
        {
          world: {
            // Rail 13 has no market at all.
            rails: [VN_TRENDING, TH_TRENDING, rail(13, 'trending')],
          },
        },
      );
      step(
        '342-head-office-with-no-market-inserts-a-new-id-as-thai',
        save({ rails: [sent('fresh')] }),
        { world: { rails: [VN_TRENDING] } },
      );
      step(
        '343-vietnam-deletes-and-writes-only-vietnam-rails-past-thai-ones-first',
        save(
          {
            rails: [
              sent('trending', { brandsDesktop: [entry(2)], brandsMobile: [] }),
            ],
          },
          'VN',
        ),
        {
          world: {
            rails: [TH_TRENDING, VN_TRAVEL, TH_MAKEUP, VN_TRENDING],
          },
        },
      );
      step(
        '344-vietnam-with-no-vietnam-rail-inserts-one-tagged-vietnam',
        save(
          {
            rails: [
              sent('trending', { brandsDesktop: [entry(2)], brandsMobile: [] }),
            ],
          },
          'VN',
        ),
        { world: { rails: [TH_TRENDING, TH_TRAVEL] } },
      );
      step(
        '345-vietnam-keeps-a-sent-vietnam-rail-it-does-not-delete',
        save(
          {
            rails: [
              sent('trending', { brandsDesktop: [entry(2)], brandsMobile: [] }),
              sent('travel', {
                position: 1,
                brandsDesktop: [entry(2)],
                brandsMobile: [],
              }),
            ],
          },
          'VN',
        ),
        { world: { rails: [VN_TRAVEL, TH_TRENDING, VN_TRENDING] } },
      );
      step(
        '346-an-empty-list-deletes-every-rail-of-the-market',
        save({ rails: [] }, 'VN'),
        { world: { rails: [TH_TRENDING, VN_TRAVEL, VN_TRENDING] } },
      );
    });

    describe('PUT /admin/landing-rails: a store that fails', () => {
      const body = {
        rails: [sent('trending'), sent('travel', { position: 1 })],
      };
      const duplicateKey = () =>
        new mongoose.mongo.MongoServerError({
          message: 'E11000 duplicate key error (synthetic stand-in)',
          code: 11000,
        });
      step(
        '350-a-duplicate-key-from-the-rail-write-answers-400',
        save(body, 'TH'),
        {
          around: withInstalled(
            failOn(rails, 'updateOne', 1, { reason: duplicateKey() }),
          ),
        },
      );
      step(
        '351-any-other-store-error-from-the-rail-write-answers-500',
        save(body, 'TH'),
        { around: withInstalled(failOn(rails, 'updateOne', 1)) },
      );
      step('380-eligibility-read-fails-and-nothing-is-written', save(body), {
        around: withInstalled(failOn(offers, 'find', 1)),
      });
      step('381-delete-fails-and-no-rail-is-written', save(body), {
        around: withInstalled(failOn(rails, 'deleteMany', 1)),
      });
      step('382-second-rail-write-fails-after-the-first', save(body), {
        around: withInstalled(failOn(rails, 'updateOne', 2)),
      });
      step('383-audit-append-fails-after-every-write', save(body), {
        around: withInstalled(failService(audit, 'append', 1)),
      });
    });
  },
);
