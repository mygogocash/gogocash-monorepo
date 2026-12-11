import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { OfferModule } from './offer.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgCoupon,
  insertPgDeeplink,
  insertPgFavoriteOffer,
  insertPgOffer,
  insertPgUser,
  loggerWarnLog,
  pgOfferRecordedHttp,
  withBrokenPgTable,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for offer member links and favorites (#6463 Part 11).
 */
@Module({
  imports: [LegalDocumentModule, OfferModule],
})
class OfferMemberFavoritesPgRecordedModule {}

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

function resetMintedObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
  objectId.index = 0;
}

const MEMBER = idAt(1_700_200_001);
const OTHER_MEMBER = idAt(1_700_200_002);
const EMPTY_MEMBER = idAt(1_700_200_003);
const MISSING_USER = idAt(1_700_200_099);

const ALPHA = idAt(1_700_200_010);
const BRAVO = idAt(1_700_200_011);
const CHARLIE = idAt(1_700_200_012);
const DISABLED_OFFER = idAt(1_700_200_013);
const ALPHA_ACCESSTRADE = idAt(1_700_200_014);
const MISSING_OFFER = idAt(1_700_200_098);

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (
  path: string,
  body: Record<string, unknown>,
): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const myOffers = (page: number, limit: number) =>
  post('/offer/my-offers', { page, limit });
const toggle = (offer: Types.ObjectId) =>
  post(`/offer/favorite/${offer.toHexString()}`, {});

type Row = Record<string, unknown>;

function offerRow(
  id: Types.ObjectId,
  providerId: number,
  name: string,
  extra: Row = {},
): Row {
  const slug = name.toLowerCase().replace(/\s+/g, '-');
  return {
    _id: id,
    offer_id: providerId,
    merchant_id: 600 + (providerId % 100),
    offer_name: name,
    offer_name_display: name,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    countries: ['Thailand'],
    countries_iso: ['TH'],
    categories: 'Fashion',
    is_global: false,
    commission_store: 5,
    logo: `https://cdn.example/${slug}.png`,
    logo_desktop: `https://cdn.example/${slug}-desktop.png`,
    logo_mobile: `https://cdn.example/${slug}-mobile.png`,
    offer_display_tags: {
      brand_category_enabled: true,
      brand_category_label: 'Fashion',
      extra_cashback_tag: false,
      grab_coupon_tag: false,
    },
    tracking_link: `https://track.example/${slug}`,
    commissions: [{ rate: '9%' }],
    brand_id: idAt(1_700_200_900),
    ...extra,
  };
}

const PARTNER_LINKS = {
  name: 'Phones',
  commission_info: '14.7',
  deeplink: 'https://invl.us/raw-1',
  tracking_link: 'https://invl.us/raw-1',
  url: 'https://invl.us/raw-1',
  future_internal: 'x',
};

function userRow(id: Types.ObjectId, name: string): Row {
  const slug = name.toLowerCase().replace(/\s+/g, '-');
  return {
    _id: id,
    id_firebase: `recorded-${slug}`,
    username: slug,
    name,
    email: `${slug}@example.com`,
  };
}

function linkRow(
  seconds: number,
  member: Types.ObjectId,
  providerId: number,
  extra: Row = {},
): Row {
  return {
    _id: idAt(seconds),
    offer_id: providerId,
    merchant_id: 600 + (providerId % 100),
    user_id: member,
    source: 'involve',
    deeplink: `https://example.com/link-${seconds}`,
    ...extra,
  };
}

const LINKS: Row[] = [
  linkRow(1_700_200_031, MEMBER, 501, {
    deeplink: 'https://example.com/alpha',
  }),
  linkRow(1_700_200_032, MEMBER, 501, {
    source: 'accesstrade',
    destination_url: 'https://shop.example/alpha',
    deeplink: 'https://example.com/alpha-accesstrade-creative',
  }),
  linkRow(1_700_200_033, MEMBER, 502, {
    deeplink: 'https://example.com/bravo',
  }),
  linkRow(1_700_200_034, MEMBER, 5031, {
    merchant_id: 103877,
    deeplink: 'https://invl.me/shopee-th-member',
  }),
  linkRow(1_700_200_035, MEMBER, 777, {
    source: 'involve_xtra_click',
    deeplink: 'https://invl.me/xtra-shop?shop=2422275',
  }),
  linkRow(1_700_200_036, MEMBER, 503, {
    source: 'accesstrade',
    deeplink: 'https://atth.me/untagged-quicklink',
  }),
  linkRow(1_700_200_037, OTHER_MEMBER, 502, {
    deeplink: 'https://example.com/other-members-link',
  }),
];

function favoriteRow(
  seconds: number,
  member: Types.ObjectId,
  offer: unknown,
  extra: Row = {},
): Row {
  return {
    _id: idAt(seconds),
    user_id: member,
    ...(offer === undefined ? {} : { offer_id: offer }),
    createdAt: new Date('2026-11-10T05:00:00.000Z'),
    updatedAt: new Date('2026-11-10T05:00:00.000Z'),
    __v: 0,
    ...extra,
  };
}

const FAVORITE_ID = (n: number) => 1_700_200_040 + n;

async function seedWorld(pool: Pool, schema: string): Promise<void> {
  for (const row of [
    userRow(MEMBER, 'Recorded Member'),
    userRow(OTHER_MEMBER, 'Other Member'),
    userRow(EMPTY_MEMBER, 'Empty Member'),
  ]) {
    await insertPgUser(pool, schema, row);
  }
  for (const row of [
    offerRow(ALPHA, 501, 'Alpha Shop', {
      product_type: [PARTNER_LINKS],
      logo_circle: 'https://cdn.example/alpha-circle.png',
    }),
    offerRow(BRAVO, 502, 'Bravo Store'),
    offerRow(CHARLIE, 503, 'Charlie Mart', { source: 'accesstrade' }),
    offerRow(DISABLED_OFFER, 504, 'Delta Closed', {
      disabled: true,
      status: 'rejected',
    }),
    offerRow(ALPHA_ACCESSTRADE, 501, 'Alpha Shop AT', {
      source: 'accesstrade',
    }),
  ]) {
    await insertPgOffer(pool, schema, row);
  }
  for (const row of LINKS) {
    await insertPgDeeplink(pool, schema, row);
  }
  await insertPgCoupon(pool, schema, {
    _id: idAt(1_700_200_060),
    name: 'Recorded 50',
    code: 'REC50',
    code_enabled: true,
    offer_id: ALPHA,
    start_date: '2026-11-01',
    end_date: '2026-11-30',
    quantity: 0,
    quantity_used: 0,
    disabled: false,
  });
}

describePgOfferRecorded(
  'offer member links and favorites PG19 recorded parity (#6463 Part 11)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    const caller = { sub: MEMBER.toHexString() };
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let httpServer: () => App;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;
    const FAVORITES_RECORDED_DIR = path.join(
      __dirname,
      '../test-support/recorded/offer-member-favorites',
    );
    const extraReplayed = new Set<string>();

    const readRecordedBody = (name: string) =>
      JSON.parse(
        readFileSync(path.join(FAVORITES_RECORDED_DIR, `${name}.json`), 'utf8'),
      ) as {
        request: RecordedRequest;
        response: {
          status: number;
          body: {
            data: Array<{ _id: string } & Record<string, unknown>>;
            limit: number;
            page: number;
            total: number;
            totalPages: number;
          };
        };
      };

    const replayUnorderedFavorites = async (
      name: string,
      req: RecordedRequest,
    ): Promise<void> => {
      extraReplayed.add(`${name}.json`);
      const recorded = readRecordedBody(name);
      expect(req).toStrictEqual(recorded.request);
      const res = await request(httpServer()).get(req.path);
      expect(res.status).toBe(recorded.response.status);
      const body = JSON.parse(res.text) as typeof recorded.response.body;
      const byId = (rows: Array<{ _id: string } & Record<string, unknown>>) =>
        [...rows].sort((a, b) => a._id.localeCompare(b._id));
      expect({ ...body, data: byId(body.data) }).toStrictEqual({
        ...recorded.response.body,
        data: byId(recorded.response.body.data),
      });
    };

    const insertFavorites = async (rows: Row[]) => {
      for (const row of rows) {
        await insertPgFavoriteOffer(pool, schema, row);
      }
    };

    beforeAll(async () => {
      const warnLog = loggerWarnLog();
      const booted = await bootPgOfferApp({
        modules: [
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
          OfferMemberFavoritesPgRecordedModule,
        ],
        guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
        user: caller,
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-11-15T05:00:00.000Z'));
      closeApp = booted.close;
      pool = booted.pool;
      httpServer = () => booted.app.getHttpServer();
      await seedWorld(pool, schema);
      const runner = pgOfferRecordedHttp(httpServer, FAVORITES_RECORDED_DIR, {
        effects: { warnings: warnLog },
      });
      replay = runner;
      unreplayed = () =>
        runner.unreplayed().filter((file) => !extraReplayed.has(file));
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed(),
            'offer-member-favorites',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      caller.sub = MEMBER.toHexString();
      resetMintedObjectIds();
      await pool.query(`DELETE FROM "${schema}".favorite_offers`);
    });

    describe('POST /offer/my-offers', () => {
      it('01-my-offers-first-page-shapes-each-row', () =>
        replay('01-my-offers-first-page-shapes-each-row', myOffers(1, 3)));

      it('02-my-offers-second-page-names-by-offer-id-and-source', () =>
        replay(
          '02-my-offers-second-page-names-by-offer-id-and-source',
          myOffers(2, 3),
        ));

      it('03-my-offers-past-the-last-page-reads-no-names', () =>
        replay(
          '03-my-offers-past-the-last-page-reads-no-names',
          myOffers(9, 3),
        ));

      it('04-my-offers-lists-only-the-members-own-links', () => {
        caller.sub = OTHER_MEMBER.toHexString();
        return replay(
          '04-my-offers-lists-only-the-members-own-links',
          myOffers(1, 10),
        );
      });

      it('05-my-offers-a-member-with-no-links-reads-no-names', () => {
        caller.sub = EMPTY_MEMBER.toHexString();
        return replay(
          '05-my-offers-a-member-with-no-links-reads-no-names',
          myOffers(1, 10),
        );
      });

      it('06-my-offers-a-member-that-is-not-stored-reads-no-links', () => {
        caller.sub = MISSING_USER.toHexString();
        return replay(
          '06-my-offers-a-member-that-is-not-stored-reads-no-links',
          myOffers(1, 10),
        );
      });

      it('07-my-offers-a-subject-that-is-not-an-id-reads-nothing', () => {
        caller.sub = 'not-an-object-id';
        return replay(
          '07-my-offers-a-subject-that-is-not-an-id-reads-nothing',
          myOffers(1, 10),
        );
      });

      it('08-my-offers-member-read-store-down', () =>
        withBrokenPgTable(pool, schema, 'users', () =>
          replay('08-my-offers-member-read-store-down', myOffers(1, 10)),
        ));

      it('09-my-offers-names-read-store-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay('09-my-offers-names-read-store-down', myOffers(1, 3)),
        ));
    });

    describe('POST /offer/favorite/:offerId', () => {
      it('10-favorite-added', () => replay('10-favorite-added', toggle(ALPHA)));

      it('11-favorite-added-beside-another-members-favorite-of-the-offer', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), OTHER_MEMBER, ALPHA),
        ]);
        await replay(
          '11-favorite-added-beside-another-members-favorite-of-the-offer',
          toggle(ALPHA),
        );
      });

      it('12-favorite-added-beside-the-members-favorite-of-another-offer', async () => {
        await insertFavorites([favoriteRow(FAVORITE_ID(1), MEMBER, BRAVO)]);
        await replay(
          '12-favorite-added-beside-the-members-favorite-of-another-offer',
          toggle(ALPHA),
        );
      });

      it('13-favorite-removed', async () => {
        await insertFavorites([favoriteRow(FAVORITE_ID(1), MEMBER, ALPHA)]);
        await replay('13-favorite-removed', toggle(ALPHA));
      });

      it('14-favorite-removed-leaves-the-other-offer-and-the-other-member', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, BRAVO),
          favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA),
          favoriteRow(FAVORITE_ID(3), OTHER_MEMBER, ALPHA),
        ]);
        await replay(
          '14-favorite-removed-leaves-the-other-offer-and-the-other-member',
          toggle(ALPHA),
        );
      });

      it('15-favorite-stored-twice-removes-one-row-and-keeps-the-other', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, ALPHA),
          favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA),
        ]);
        await replay(
          '15-favorite-stored-twice-removes-one-row-and-keeps-the-other',
          toggle(ALPHA),
        );
      });

      it('16-favorite-of-an-offer-that-is-not-stored-is-accepted', () =>
        replay(
          '16-favorite-of-an-offer-that-is-not-stored-is-accepted',
          toggle(MISSING_OFFER),
        ));

      it('17-favorite-an-offer-id-that-is-not-an-id-reads-nothing', () =>
        replay(
          '17-favorite-an-offer-id-that-is-not-an-id-reads-nothing',
          post('/offer/favorite/not-an-object-id', {}),
        ));

      it('18-favorite-a-subject-that-is-not-an-id-reads-nothing', () => {
        caller.sub = 'not-an-object-id';
        return replay(
          '18-favorite-a-subject-that-is-not-an-id-reads-nothing',
          toggle(ALPHA),
        );
      });

      it('19-favorite-insert-store-down', () =>
        withBrokenPgTable(pool, schema, 'favorite_offers', () =>
          replay('19-favorite-insert-store-down', toggle(ALPHA)),
        ));

      it('20-favorite-delete-store-down', async () => {
        await insertFavorites([favoriteRow(FAVORITE_ID(1), MEMBER, ALPHA)]);
        await withBrokenPgTable(pool, schema, 'favorite_offers', () =>
          replay('20-favorite-delete-store-down', toggle(ALPHA)),
        );
      });
    });

    describe('GET /offer/favorite/:page/:limit', () => {
      const three = () => [
        favoriteRow(FAVORITE_ID(1), MEMBER, CHARLIE),
        favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA),
        favoriteRow(FAVORITE_ID(3), MEMBER, BRAVO),
      ];

      it('21-favorites-first-page-of-three', async () => {
        // OfferFavoritePort promises no order; Mongo returns favorite_user_offer_v1
        // index order while PG returns seq ASC, id ASC. Verify page metadata and
        // that page 1 + page 2 cover the exact recorded set of 3 items.
        extraReplayed.add('21-favorites-first-page-of-three.json');
        await insertFavorites(three());
        const rec1 = readRecordedBody('21-favorites-first-page-of-three');
        const rec2 = readRecordedBody('22-favorites-second-page-of-three');
        const res1 = await request(httpServer()).get('/offer/favorite/1/2');
        const res2 = await request(httpServer()).get('/offer/favorite/2/2');
        expect(res1.status).toBe(rec1.response.status);
        const b1 = JSON.parse(res1.text) as typeof rec1.response.body;
        const b2 = JSON.parse(res2.text) as typeof rec2.response.body;
        expect({
          page: b1.page,
          limit: b1.limit,
          total: b1.total,
          totalPages: b1.totalPages,
          len: b1.data.length,
        }).toStrictEqual({
          page: rec1.response.body.page,
          limit: rec1.response.body.limit,
          total: rec1.response.body.total,
          totalPages: rec1.response.body.totalPages,
          len: rec1.response.body.data.length,
        });
        const byId = (rows: Array<{ _id: string } & Record<string, unknown>>) =>
          [...rows].sort((a, b) => a._id.localeCompare(b._id));
        expect(byId([...b1.data, ...b2.data])).toStrictEqual(
          byId([...rec1.response.body.data, ...rec2.response.body.data]),
        );
      });

      it('22-favorites-second-page-of-three', async () => {
        extraReplayed.add('22-favorites-second-page-of-three.json');
        await insertFavorites(three());
        const rec2 = readRecordedBody('22-favorites-second-page-of-three');
        const res2 = await request(httpServer()).get('/offer/favorite/2/2');
        expect(res2.status).toBe(rec2.response.status);
        const b2 = JSON.parse(res2.text) as typeof rec2.response.body;
        expect({
          page: b2.page,
          limit: b2.limit,
          total: b2.total,
          totalPages: b2.totalPages,
          len: b2.data.length,
        }).toStrictEqual({
          page: rec2.response.body.page,
          limit: rec2.response.body.limit,
          total: rec2.response.body.total,
          totalPages: rec2.response.body.totalPages,
          len: rec2.response.body.data.length,
        });
      });

      it('23-favorites-limit-is-capped-at-100', async () => {
        await insertFavorites(three());
        await replayUnorderedFavorites(
          '23-favorites-limit-is-capped-at-100',
          get('/offer/favorite/1/100000'),
        );
      });

      it('24-favorites-page-zero-and-a-negative-limit-clamp-to-one', async () => {
        extraReplayed.add(
          '24-favorites-page-zero-and-a-negative-limit-clamp-to-one.json',
        );
        await insertFavorites(three());
        const rec = readRecordedBody(
          '24-favorites-page-zero-and-a-negative-limit-clamp-to-one',
        );
        const res = await request(httpServer()).get('/offer/favorite/0/-5');
        expect(res.status).toBe(rec.response.status);
        const body = JSON.parse(res.text) as typeof rec.response.body;
        expect({
          page: body.page,
          limit: body.limit,
          total: body.total,
          totalPages: body.totalPages,
          len: body.data.length,
        }).toStrictEqual({
          page: rec.response.body.page,
          limit: rec.response.body.limit,
          total: rec.response.body.total,
          totalPages: rec.response.body.totalPages,
          len: rec.response.body.data.length,
        });
      });

      it('25-favorites-an-offer-that-is-gone-answers-null', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, MISSING_OFFER),
          favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA),
        ]);
        await replayUnorderedFavorites(
          '25-favorites-an-offer-that-is-gone-answers-null',
          get('/offer/favorite/1/10'),
        );
      });

      it('26-favorites-a-row-with-no-offer-id-keeps-no-offer', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, undefined),
          favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA),
        ]);
        await replay(
          '26-favorites-a-row-with-no-offer-id-keeps-no-offer',
          get('/offer/favorite/1/10'),
        );
      });

      it('27-favorites-a-row-with-a-null-offer-id-keeps-null', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, null),
          favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA),
        ]);
        await replay(
          '27-favorites-a-row-with-a-null-offer-id-keeps-null',
          get('/offer/favorite/1/10'),
        );
      });

      it('28-favorites-an-offer-id-stored-as-text-still-finds-its-offer', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, ALPHA.toHexString()),
          favoriteRow(FAVORITE_ID(2), MEMBER, BRAVO),
        ]);
        await replay(
          '28-favorites-an-offer-id-stored-as-text-still-finds-its-offer',
          get('/offer/favorite/1/10'),
        );
      });

      it('29-favorites-the-same-offer-twice-lists-it-twice', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, ALPHA),
          favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA),
          favoriteRow(FAVORITE_ID(3), MEMBER, BRAVO),
        ]);
        await replay(
          '29-favorites-the-same-offer-twice-lists-it-twice',
          get('/offer/favorite/1/10'),
        );
      });

      it('30-favorites-a-disabled-rejected-offer-keeps-its-flags', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, DISABLED_OFFER),
        ]);
        await replay(
          '30-favorites-a-disabled-rejected-offer-keeps-its-flags',
          get('/offer/favorite/1/10'),
        );
      });

      it('31-favorites-the-card-fields-only-and-public-product-types', async () => {
        await insertFavorites([favoriteRow(FAVORITE_ID(1), MEMBER, ALPHA)]);
        await replay(
          '31-favorites-the-card-fields-only-and-public-product-types',
          get('/offer/favorite/1/10'),
        );
      });

      it('32-favorites-lists-and-counts-only-the-members-own-rows', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), OTHER_MEMBER, ALPHA),
          favoriteRow(FAVORITE_ID(2), MEMBER, BRAVO),
          favoriteRow(FAVORITE_ID(3), OTHER_MEMBER, BRAVO),
        ]);
        await replay(
          '32-favorites-lists-and-counts-only-the-members-own-rows',
          get('/offer/favorite/1/10'),
        );
      });

      it('33-favorites-none-reads-no-offers', () => {
        caller.sub = EMPTY_MEMBER.toHexString();
        return replay(
          '33-favorites-none-reads-no-offers',
          get('/offer/favorite/1/10'),
        );
      });

      it('34-favorites-a-subject-that-is-not-an-id-reads-nothing', () => {
        caller.sub = 'not-an-object-id';
        return replay(
          '34-favorites-a-subject-that-is-not-an-id-reads-nothing',
          get('/offer/favorite/1/10'),
        );
      });

      it('35-favorites-list-read-store-down', async () => {
        await insertFavorites(three());
        await withBrokenPgTable(pool, schema, 'favorite_offers', () =>
          replay(
            '35-favorites-list-read-store-down',
            get('/offer/favorite/1/10'),
          ),
        );
      });

      it('36-favorites-offer-read-store-down', async () => {
        await insertFavorites(three());
        await withBrokenPgTable(pool, schema, 'offers', () =>
          replay(
            '36-favorites-offer-read-store-down',
            get('/offer/favorite/1/10'),
          ),
        );
      });

      it('37-favorites-count-store-down', async () => {
        await insertFavorites(three());
        await withBrokenPgTable(pool, schema, 'favorite_offers', () =>
          replay('37-favorites-count-store-down', get('/offer/favorite/1/10')),
        );
      });

      it('39-favorites-only-rows-with-no-offer-id-read-no-offers', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, undefined),
          favoriteRow(FAVORITE_ID(2), MEMBER, undefined),
        ]);
        await replay(
          '39-favorites-only-rows-with-no-offer-id-read-no-offers',
          get('/offer/favorite/1/10'),
        );
      });

      it('40-favorites-only-a-null-offer-id-reads-the-offers-for-null', async () => {
        await insertFavorites([favoriteRow(FAVORITE_ID(1), MEMBER, null)]);
        await replay(
          '40-favorites-only-a-null-offer-id-reads-the-offers-for-null',
          get('/offer/favorite/1/10'),
        );
      });

      it('41-favorites-the-same-offer-as-an-id-and-as-text', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, ALPHA),
          favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA.toHexString()),
          favoriteRow(FAVORITE_ID(3), MEMBER, BRAVO),
        ]);
        await replayUnorderedFavorites(
          '41-favorites-the-same-offer-as-an-id-and-as-text',
          get('/offer/favorite/1/10'),
        );
      });

      it('38-favorites-with-the-automatic-card-tags-on-reads-the-coupons', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, ALPHA),
          favoriteRow(FAVORITE_ID(2), MEMBER, BRAVO),
        ]);
        const saved = process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
        process.env.AUTO_BRAND_CARD_TAGS_ENABLED = '1';
        try {
          await replay(
            '38-favorites-with-the-automatic-card-tags-on-reads-the-coupons',
            get('/offer/favorite/1/10'),
          );
        } finally {
          if (saved === undefined) {
            delete process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
          } else {
            process.env.AUTO_BRAND_CARD_TAGS_ENABLED = saved;
          }
        }
      });
    });
  },
);
