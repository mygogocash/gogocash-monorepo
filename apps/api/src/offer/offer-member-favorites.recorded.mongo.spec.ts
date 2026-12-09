import { Module } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { CountriesService } from 'src/countries/countries.service';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  loggerWarningLog,
  mongoCommandLog,
} from 'src/test-support/recorded-service-call';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';
import { exactCommandLog } from './testing/exact-command-log';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6463 Part 11: the member's links (`POST /offer/my-offers`) and favorites
 * (`POST /offer/favorite/:offerId`, `GET /offer/favorite/:page/:limit`),
 * recorded on the real OfferModule and a throwaway replica set before the
 * three methods move behind the data-access layer (`npm run test:mongo`).
 *
 * `offer-member.recorded.mongo.spec.ts` (Part 2) already records one answer
 * for each route. This file adds what a move could change and Part 2 does not
 * pin:
 *
 * - the exact driver command of every step, whole and in the order its keys
 *   were sent (`exactCommandLog`): the sort, the skip, the limit, the
 *   projection and the order of the favorites list's three reads;
 * - the rows each step changes, read through a second connection so that the
 *   harness's own reads are not recorded as the service's;
 * - the member's other links and favorites, and other members' rows, which a
 *   dropped filter would touch;
 * - a favorite stored twice (the index is not unique), an offer that is not
 *   stored, a favorite with no offer id, and an id stored as text;
 * - each store failure (the member read, the names read, the lookup, the
 *   insert, the delete, the list, the populated offers, the count).
 *
 * The caller's subject is a real ObjectId, and the minted-id counter and the
 * written collection are reset before each step, as in Part 2.
 */
@Module({
  imports: [LegalDocumentModule, OfferModule],
})
class OfferMemberFavoritesRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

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

const COMMANDS = [
  'users',
  'deeplinks',
  'offers',
  'favoriteoffers',
  'brands',
  'coupons',
] as const;

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const myOffers = (page: number, limit: number) =>
  post('/offer/my-offers', { page, limit });
const toggle = (offerId: Types.ObjectId) =>
  post(`/offer/favorite/${offerId.toHexString()}`, {});

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

const BOOTSTRAP_WORK: Array<[object, string]> = [
  [OfferService.prototype, 'migrateLegacyOfferIndex'],
  [LandingRailMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [SpecificPageBannerMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [CountriesService.prototype, 'seedCompiledCountries'],
];

function resetMintedObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
  objectId.index = 0;
}

type Row = Record<string, unknown>;

/**
 * A stored offer with every field the favorites card reads, and the fields it
 * must not: the partner's tracking link, commissions and the brand id.
 */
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
    categories: 'Fashion',
    countries: ['Thailand'],
    countries_iso: ['TH'],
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

/**
 * Six links of the member, oldest first by `_id`, so a page of three reads the
 * newest three: an AccessTrade quicklink with no landing page (its link is
 * left out), an Xtra click (its link gets the member tag), a Shopee TH link
 * (marked share-restricted, its link left out), then Bravo, an AccessTrade
 * creative of the offer Alpha shares its provider id with, and Alpha.
 * Another member's link sits among them.
 */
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
  const row: Row = {
    _id: idAt(seconds),
    user_id: member,
    ...(offer === undefined ? {} : { offer_id: offer }),
    createdAt: new Date('2026-11-10T05:00:00.000Z'),
    updatedAt: new Date('2026-11-10T05:00:00.000Z'),
    __v: 0,
    ...extra,
  };
  return row;
}

const FAVORITE_ID = (n: number) => 1_700_200_040 + n;

async function seedWorld(connection: Connection): Promise<void> {
  await connection
    .collection('users')
    .insertMany([
      userRow(MEMBER, 'Recorded Member'),
      userRow(OTHER_MEMBER, 'Other Member'),
      userRow(EMPTY_MEMBER, 'Empty Member'),
    ]);
  await connection.collection('offers').insertMany([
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
  ]);
  await connection.collection('deeplinks').insertMany(LINKS);
  await connection.collection('coupons').insertOne({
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

async function storeDown(
  target: object,
  method: string,
  replay: (name: string, req: RecordedRequest) => Promise<void>,
  name: string,
  req: RecordedRequest,
): Promise<void> {
  const spy = jest
    .spyOn(target as Record<string, () => unknown>, method)
    .mockImplementation(() => {
      throw new Error('mongo down');
    });
  try {
    await replay(name, req);
  } finally {
    spy.mockRestore();
  }
}

describeLocalMongo(
  'offer member links and favorites, recorded with the exact commands (#6463 Part 11)',
  () => {
    jest.setTimeout(120_000);
    const caller = { sub: MEMBER.toHexString() };
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    // A second connection reads the rows each step changed, so the harness's
    // own reads are not in the step's commands.
    let quiet: Connection | undefined;
    const started = useRecordedApp('offer-member-favorites', baseMongoUri!, {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        OfferMemberFavoritesRecordedModule,
      ],
      guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      effects: {
        warnings: loggerWarningLog(),
        commands: mongoCommandLog(() => connection(), COMMANDS),
        exact: exactCommandLog(() => connection(), COMMANDS),
        favoriteoffers: changedRowsIn(() => quiet!, 'favoriteoffers'),
      },
    });
    connection = started.connection;
    const { replay } = started;

    const model = (name: string) => connection().model(name);
    const insertFavorites = (rows: Row[]) =>
      connection().collection('favoriteoffers').insertMany(rows);

    beforeAll(async () => {
      resetMintedObjectIds();
      await seedWorld(connection());
      quiet = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
        )
        .asPromise();
    });

    afterAll(async () => {
      await quiet?.close();
    });

    beforeEach(async () => {
      caller.sub = MEMBER.toHexString();
      resetMintedObjectIds();
      await connection().collection('favoriteoffers').deleteMany({});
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
        storeDown(
          model('User'),
          'findOne',
          replay,
          '08-my-offers-member-read-store-down',
          myOffers(1, 10),
        ));

      it('09-my-offers-names-read-store-down', () =>
        storeDown(
          model('Offer'),
          'find',
          replay,
          '09-my-offers-names-read-store-down',
          myOffers(1, 3),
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
        storeDown(
          model('FavoriteOffer').prototype,
          'save',
          replay,
          '19-favorite-insert-store-down',
          toggle(ALPHA),
        ));

      it('20-favorite-delete-store-down', async () => {
        await insertFavorites([favoriteRow(FAVORITE_ID(1), MEMBER, ALPHA)]);
        await storeDown(
          model('FavoriteOffer'),
          'deleteOne',
          replay,
          '20-favorite-delete-store-down',
          toggle(ALPHA),
        );
      });
    });

    describe('GET /offer/favorite/:page/:limit', () => {
      /** Stored out of offer order: Charlie, Alpha, Bravo, Delta. */
      const three = () => [
        favoriteRow(FAVORITE_ID(1), MEMBER, CHARLIE),
        favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA),
        favoriteRow(FAVORITE_ID(3), MEMBER, BRAVO),
      ];

      it('21-favorites-first-page-of-three', async () => {
        await insertFavorites(three());
        await replay(
          '21-favorites-first-page-of-three',
          get('/offer/favorite/1/2'),
        );
      });

      it('22-favorites-second-page-of-three', async () => {
        await insertFavorites(three());
        await replay(
          '22-favorites-second-page-of-three',
          get('/offer/favorite/2/2'),
        );
      });

      it('23-favorites-limit-is-capped-at-100', async () => {
        await insertFavorites(three());
        await replay(
          '23-favorites-limit-is-capped-at-100',
          get('/offer/favorite/1/100000'),
        );
      });

      it('24-favorites-page-zero-and-a-negative-limit-clamp-to-one', async () => {
        await insertFavorites(three());
        await replay(
          '24-favorites-page-zero-and-a-negative-limit-clamp-to-one',
          get('/offer/favorite/0/-5'),
        );
      });

      it('25-favorites-an-offer-that-is-gone-answers-null', async () => {
        await insertFavorites([
          favoriteRow(FAVORITE_ID(1), MEMBER, MISSING_OFFER),
          favoriteRow(FAVORITE_ID(2), MEMBER, ALPHA),
        ]);
        await replay(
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
        await storeDown(
          model('FavoriteOffer'),
          'find',
          replay,
          '35-favorites-list-read-store-down',
          get('/offer/favorite/1/10'),
        );
      });

      it('36-favorites-offer-read-store-down', async () => {
        await insertFavorites(three());
        await storeDown(
          model('Offer'),
          'find',
          replay,
          '36-favorites-offer-read-store-down',
          get('/offer/favorite/1/10'),
        );
      });

      it('37-favorites-count-store-down', async () => {
        await insertFavorites(three());
        await storeDown(
          model('FavoriteOffer'),
          'countDocuments',
          replay,
          '37-favorites-count-store-down',
          get('/offer/favorite/1/10'),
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
        await replay(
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
          if (saved === undefined)
            delete process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
          else process.env.AUTO_BRAND_CARD_TAGS_ENABLED = saved;
        }
      });
    });
  },
);
