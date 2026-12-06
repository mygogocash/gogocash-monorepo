import { Module } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { CountriesService } from 'src/countries/countries.service';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  loggerWarningLog,
  mongoCommandLog,
} from 'src/test-support/recorded-service-call';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { buildMissionOrderDedupeKey } from './mission-order.contract';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';
import { exactCommandLog } from './testing/exact-command-log';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6463 Part 12: the member's missing-order claims, recorded on the real
 * OfferModule and a throwaway replica set before the three methods move behind
 * the data-access layer (`npm run test:mongo`):
 *
 * - `POST /offer/saveMissingOrder` -> `OfferService.saveMissingOrder`, which
 *   calls `assertMissingOrderNotRepeated` and `readClaimTapSnapshot`;
 * - `POST /offer/missing-order` -> `OfferService.getMissingOrder`.
 *   (The Plan's `POST /offer/missing-order` and `GET /offer/missing-order`
 *   names are these two routes; see `offer-member.recorded.mongo.spec.ts`.)
 *
 * `offer-member.recorded.mongo.spec.ts` (Part 2, steps 13 to 28) records one
 * answer for each branch of the route. This file adds what a move could change
 * and Part 2 does not pin:
 *
 * - the exact driver command of every step, whole and in the order its keys
 *   were sent (`exactCommandLog`), and the order the reads go out in;
 * - everything the service logs at any Nest level or through `console`, so a
 *   line the move adds or drops shows;
 * - the guard's two reads, one for each way an order can already be known
 *   (a conversion of the member, an open claim of the member), the claims it
 *   must not see (another member's, a rejected one, the legacy `orderId`);
 * - the tap the claim copies: the newest qualifying one, and each tap that
 *   must be ignored, a tap that cannot be copied and a tap log that is down;
 * - a claim that a rejected claim of the same order shuts out through the
 *   unique `dedupe_key`;
 * - the list's filters (status, purchase dates, search), its pages, the
 *   legacy rows the schema fills in, the offers and users the two populates
 *   read, and a claim whose offer id is not stored, null, absent or not an id;
 * - each store failure, one read or write at a time.
 *
 * The caller's subject is a real ObjectId, and the minted-id counter and the
 * written collection are reset before each step, as in Part 2. The rate limit
 * is off (it has no part in the move, and Part 2 records it).
 */
@Module({
  imports: [LegalDocumentModule, OfferModule],
})
class OfferMissingOrderRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

const MEMBER = idAt(1_700_300_001);
const OTHER_MEMBER = idAt(1_700_300_002);
const NO_USER_ROW = idAt(1_700_300_099);

const ALPHA = idAt(1_700_300_010);
const BRAVO = idAt(1_700_300_011);
const CHARLIE = idAt(1_700_300_012);
const MISSING_OFFER = idAt(1_700_300_098);

const COMMANDS = [
  'users',
  'offers',
  'missionorders',
  'conversions',
  'tracking_taps',
] as const;

type Row = Record<string, unknown>;

const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const claim = (
  offerId: Types.ObjectId,
  orderId: string,
  purchaseDate = '10-11-2026',
  amount = '1,250.50',
) =>
  post('/offer/saveMissingOrder', {
    offer_id: offerId.toHexString(),
    orderId,
    purchaseDate,
    note: 'Recorded claim.',
    amount,
  });
const list = (body: Row = {}) =>
  post('/offer/missing-order', { page: 1, limit: 10, search: '', ...body });

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: '1',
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

/**
 * How long a step waits, after its answer, for a command still on its way. A
 * failed read answers at once while the read beside it is still starting (the
 * list's offers and members lookups run side by side), and whether that
 * command went out before the answer arrived is a race the recording must not
 * depend on.
 */
const SETTLE_MS = 300;

function settled(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      return source.end();
    },
  };
}

/**
 * A claim's `dedupe_key` is the sha256 of the member, the offer and the order
 * id (`buildMissionOrderDedupeKey`). Written out in a recording it is 64 hex
 * characters under a field called "key", which the secret scan (gitleaks,
 * `generic-api-key`) takes for a credential. So where a recorded insert or row
 * holds one, the recording keeps this marker instead, and the hash is checked
 * against the member, offer and order id of the same row when the step is
 * recorded and when it is replayed: a hash that does not match stays in the
 * file, and fails both the scan and the replay. Part 2's recording of a saved
 * claim (`offer-member/13-missing-order-saved.json`) holds one real value.
 */
const DEDUPE_KEY_MARKER = 'sha256 of user_id, offer_id and order_id, verified';

function recordedIdHex(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value !== null && typeof value === 'object') {
    const bson = value as { $oid?: unknown; toHexString?: () => string };
    if (typeof bson.$oid === 'string') return bson.$oid;
    if (typeof bson.toHexString === 'function') return bson.toHexString();
  }
  return undefined;
}

function withVerifiedDedupeKeysNamed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withVerifiedDedupeKeysNamed);
  if (typeof value === 'string' && value.startsWith('{')) {
    try {
      return JSON.stringify(withVerifiedDedupeKeysNamed(JSON.parse(value)));
    } catch {
      return value;
    }
  }
  if (
    value === null ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return value;
  }
  const row = value as Record<string, unknown>;
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(row).map(([key, inner]) => [
      key,
      withVerifiedDedupeKeysNamed(inner),
    ]),
  );
  const user = recordedIdHex(row.user_id);
  const offer = recordedIdHex(row.offer_id);
  if (
    typeof row.dedupe_key === 'string' &&
    user !== undefined &&
    offer !== undefined &&
    typeof row.order_id === 'string' &&
    buildMissionOrderDedupeKey(user, offer, row.order_id) === row.dedupe_key
  ) {
    out.dedupe_key = DEDUPE_KEY_MARKER;
  }
  return out;
}

function dedupeKeysNamed(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      return withVerifiedDedupeKeysNamed(await source.end());
    },
  };
}

/** What the service logged during a step: every Nest level and `console`. */
function everyLog(): EffectSource {
  let capture: ReturnType<typeof captureEveryLog> | undefined;
  // A duplicate-key message names the harness's database, which carries the
  // process id and the start time.
  const scrub = (text: string) =>
    text.replace(/recorded_\w+?_\d+_\d+/g, 'recorded_<database>');
  // The exception filter logs the stack as a second text argument. Its frames
  // hold this machine's paths and the service's line numbers, so only the
  // header line is kept.
  const plain = (value: unknown): unknown => {
    if (value instanceof Error) {
      return { error: value.name, message: scrub(value.message) };
    }
    if (typeof value === 'string') {
      // The filter writes `METHOD path -> status: message` with an arrow
      // character; the recordings keep ASCII.
      return scrub(value.split('\n    at ')[0]).replace(/\u2192/g, '->');
    }
    return JSON.parse(scrub(JSON.stringify(value ?? null)));
  };
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const calls = (capture?.calls ?? []).map((call) => ({
        via: call.via,
        args: call.args.map(plain),
      }));
      capture?.restore();
      capture = undefined;
      return calls;
    },
  };
}

function offerRow(
  id: Types.ObjectId,
  providerId: number,
  name: string,
  extra: Row = {},
): Row {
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
    ...extra,
  };
}

function userRow(id: Types.ObjectId, name: string): Row {
  const slug = name.toLowerCase().replace(/\s+/g, '-');
  return {
    _id: id,
    id_firebase: `recorded-${slug}`,
    username: slug,
    name,
    email: `${slug}@example.com`,
    mobile: '0812345678',
  };
}

/** A conversion of an ordinary shop: its order is `adv_sub2` (#3093). */
function conversionRow(
  seconds: number,
  member: Types.ObjectId,
  orderId: string,
  status: string,
): Row {
  return {
    _id: idAt(seconds),
    user_id: member,
    merchant_id: 601,
    offer_name: 'Recorded Shop',
    adv_sub2: orderId,
    conversion_id: seconds,
    conversion_status: status,
    datetime_conversion: new Date('2026-11-09T05:00:00.000Z'),
  };
}

function tapRow(seconds: number, extra: Row): Row {
  return {
    _id: idAt(seconds),
    user_id: MEMBER,
    offer_id: 501,
    partner: 'involve',
    result: 'success',
    flow: 'shop_now',
    client_platform: 'android',
    client_version: '1.2.3',
    occurred_at: new Date('2026-11-10T08:00:00.000Z'),
    ...extra,
  };
}

async function seedWorld(connection: Connection): Promise<void> {
  await connection
    .collection('users')
    .insertMany([
      userRow(MEMBER, 'Recorded Member'),
      userRow(OTHER_MEMBER, 'Other Member'),
    ]);
  await connection
    .collection('offers')
    .insertMany([
      offerRow(ALPHA, 501, 'Alpha Shop'),
      offerRow(BRAVO, 502, 'Bravo Store'),
      offerRow(CHARLIE, 503, 'Charlie Mart'),
    ]);
  await connection
    .collection('conversions')
    .insertMany([
      conversionRow(1_700_300_101, MEMBER, 'ORD-7001', 'approved'),
      conversionRow(1_700_300_102, MEMBER, 'ORD-7002', 'pending'),
      conversionRow(1_700_300_103, MEMBER, 'ORD-7003', 'rejected'),
      conversionRow(1_700_300_104, OTHER_MEMBER, 'ORD-7004', 'approved'),
    ]);
  // Taps on Alpha: an old one, the newest qualifying one, and three that a
  // claim must never copy: a later failed one, another member's, and one after
  // the purchase day. Bravo's only tap has no flow, Charlie's names a client
  // that is not a platform.
  await connection.collection('tracking_taps').insertMany([
    tapRow(1_700_300_201, {
      occurred_at: new Date('2026-11-08T03:00:00.000Z'),
      client_platform: 'ios',
      client_version: '1.0.10',
    }),
    tapRow(1_700_300_202, {}),
    tapRow(1_700_300_203, {
      result: 'failed',
      occurred_at: new Date('2026-11-10T09:00:00.000Z'),
    }),
    tapRow(1_700_300_204, {
      user_id: OTHER_MEMBER,
      occurred_at: new Date('2026-11-10T09:30:00.000Z'),
    }),
    tapRow(1_700_300_205, {
      occurred_at: new Date('2026-11-14T10:00:00.000Z'),
    }),
    (() => {
      const noFlow = tapRow(1_700_300_206, { offer_id: 502 });
      delete noFlow.flow;
      return noFlow;
    })(),
    tapRow(1_700_300_207, {
      offer_id: 503,
      client_platform: 'desktop',
      client_version: '9.9',
    }),
  ]);
}

/** A stored claim, as the app writes it today. */
function claimRow(
  seconds: number,
  member: Types.ObjectId,
  orderId: string,
  extra: Row = {},
): Row {
  return {
    _id: idAt(seconds),
    user_id: member,
    offer_id: ALPHA,
    order_id: orderId,
    order_amount: 100,
    currency: 'THB',
    purchase_date: new Date('2026-11-10T00:00:00.000Z'),
    remarks: 'Recorded claim.',
    status: 'pending',
    schema_version: 2,
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 501,
      name: 'Alpha Shop',
    },
    createdAt: new Date('2026-11-11T05:00:00.000Z'),
    updatedAt: new Date('2026-11-11T05:00:00.000Z'),
    ...extra,
  };
}

/** The claims the list steps read. Another member's claim sits among them. */
const LIST_WORLD: Row[] = [
  claimRow(1_700_300_301, MEMBER, 'ORD-7101', {
    purchase_date: new Date('2026-11-01T00:00:00.000Z'),
  }),
  claimRow(1_700_300_302, MEMBER, 'ORD-7102', {
    status: 'under_review',
    offer_id: BRAVO,
    purchase_date: new Date('2026-11-05T00:00:00.000Z'),
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 502,
      name: 'Bravo Store',
    },
  }),
  claimRow(1_700_300_303, MEMBER, 'ORD-7103', {
    status: 'approved',
    purchase_date: new Date('2026-11-10T00:00:00.000Z'),
    resolved_at: new Date('2026-11-13T05:00:00.000Z'),
  }),
  claimRow(1_700_300_304, MEMBER, 'ORD-7104', {
    status: 'rejected',
    purchase_date: new Date('2026-11-12T00:00:00.000Z'),
    rejection_reason_type: 'no_matching_click',
    resolved_at: new Date('2026-11-14T05:00:00.000Z'),
  }),
  // The shape before the canonical contract: no `order_id`, `status`,
  // `currency` or `offer_snapshot`; `orderId`, `amount`, `purchaseDate` and
  // `note` as text, and `created_at`. The schema fills in what it has defaults
  // for when the row is read as a document.
  {
    _id: idAt(1_700_300_305),
    user_id: MEMBER,
    offer_id: ALPHA,
    orderId: 'LEGACY-7105',
    amount: '99.00',
    purchaseDate: '2026-11-03',
    note: 'A legacy note.',
    created_at: new Date('2026-11-04T05:00:00.000Z'),
  },
  claimRow(1_700_300_306, OTHER_MEMBER, 'ORD-7101-OTHER'),
  // Claims whose `offer_id` is not an offer the list can read: an offer that is
  // not stored, null, no key, and an id as 24-hex text.
  claimRow(1_700_300_311, MEMBER, 'GHOST-1', { offer_id: MISSING_OFFER }),
  claimRow(1_700_300_312, MEMBER, 'GHOST-2', { offer_id: null }),
  (() => {
    const row = claimRow(1_700_300_313, MEMBER, 'GHOST-3');
    delete row.offer_id;
    return row;
  })(),
  claimRow(1_700_300_315, MEMBER, 'GHOST-5', {
    offer_id: ALPHA.toHexString(),
  }),
];

/**
 * A claim whose stored `offer_id` is text that is not an id. The list's offers
 * lookup casts it and fails, so a page that holds it fails whole. It has its
 * own step, because it would fail every other list step.
 */
const NOT_AN_ID_CLAIM: Row = claimRow(1_700_300_314, MEMBER, 'GHOST-4', {
  offer_id: 'not-an-id',
});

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
  'offer missing-order claims, recorded with the exact commands (#6463 Part 12)',
  () => {
    jest.setTimeout(120_000);
    const caller = { sub: MEMBER.toHexString() };
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    // A second connection reads the rows each step changed, so the harness's
    // own reads are not in the step's commands.
    let quiet: Connection | undefined;
    const started = useRecordedApp('offer-missing-order', baseMongoUri!, {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        OfferMissingOrderRecordedModule,
      ],
      guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      effects: {
        warnings: loggerWarningLog(),
        logs: everyLog(),
        commands: settled(
          dedupeKeysNamed(mongoCommandLog(() => connection(), COMMANDS)),
        ),
        exact: dedupeKeysNamed(exactCommandLog(() => connection(), COMMANDS)),
        missionorders: dedupeKeysNamed(
          changedRowsIn(() => quiet!, 'missionorders'),
        ),
      },
    });
    connection = started.connection;
    const { replay } = started;

    const model = (name: string) => connection().model(name);
    const insertClaims = (rows: Row[]) =>
      connection().collection('missionorders').insertMany(rows);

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
      await connection().collection('missionorders').deleteMany({});
    });

    describe('POST /offer/saveMissingOrder: the tap the claim copies', () => {
      it('01-save-copies-the-newest-successful-tap-of-the-member-before-the-purchase-day', () =>
        replay(
          '01-save-copies-the-newest-successful-tap-of-the-member-before-the-purchase-day',
          claim(ALPHA, 'ORD-7201', '10-11-2026'),
        ));

      it('02-save-copies-an-older-tap-when-the-newer-ones-fall-after-the-purchase-day', () =>
        replay(
          '02-save-copies-an-older-tap-when-the-newer-ones-fall-after-the-purchase-day',
          claim(ALPHA, 'ORD-7202', '09-11-2026'),
        ));

      it('03-save-with-no-tap-before-the-purchase-day-is-saved-without-one', () =>
        replay(
          '03-save-with-no-tap-before-the-purchase-day-is-saved-without-one',
          claim(ALPHA, 'ORD-7203', '05-11-2026'),
        ));

      it('04-save-does-not-copy-a-tap-that-has-no-flow', () =>
        replay(
          '04-save-does-not-copy-a-tap-that-has-no-flow',
          claim(BRAVO, 'ORD-7204'),
        ));

      it('05-save-copies-a-tap-without-its-client-when-the-client-is-not-a-platform', () =>
        replay(
          '05-save-copies-a-tap-without-its-client-when-the-client-is-not-a-platform',
          claim(CHARLIE, 'ORD-7205'),
        ));

      it('06-save-with-the-tap-log-down-is-saved-without-a-snapshot', () =>
        storeDown(
          model('TrackingTap'),
          'findOne',
          replay,
          '06-save-with-the-tap-log-down-is-saved-without-a-snapshot',
          claim(ALPHA, 'ORD-7206'),
        ));
    });

    describe('POST /offer/saveMissingOrder: the order is already known', () => {
      it('07-save-with-an-order-number-no-conversion-can-carry-skips-both-lookups', () =>
        replay(
          '07-save-with-an-order-number-no-conversion-can-carry-skips-both-lookups',
          claim(ALPHA, 'ORDERABC'),
        ));

      it('08-save-is-refused-for-an-order-the-partner-approved', () =>
        replay(
          '08-save-is-refused-for-an-order-the-partner-approved',
          claim(ALPHA, 'ORD-7001'),
        ));

      it('09-save-is-refused-for-an-order-still-pending-at-the-partner', () =>
        replay(
          '09-save-is-refused-for-an-order-still-pending-at-the-partner',
          claim(ALPHA, 'ORD-7002'),
        ));

      it('10-save-is-refused-for-an-order-the-partner-rejected', () =>
        replay(
          '10-save-is-refused-for-an-order-the-partner-rejected',
          claim(ALPHA, 'ORD-7003'),
        ));

      it('11-save-is-not-refused-for-an-order-another-member-has-tracked', () =>
        replay(
          '11-save-is-not-refused-for-an-order-another-member-has-tracked',
          claim(ALPHA, 'ORD-7004'),
        ));

      it('12-save-is-refused-for-an-open-claim-typed-in-another-case-with-spaces', async () => {
        await insertClaims([claimRow(1_700_300_401, MEMBER, '  ord-7010 ')]);
        await replay(
          '12-save-is-refused-for-an-open-claim-typed-in-another-case-with-spaces',
          claim(BRAVO, 'ORD-7010'),
        );
      });

      it('13-save-is-refused-for-a-claim-stored-under-the-legacy-order-id-field', async () => {
        await insertClaims([
          {
            _id: idAt(1_700_300_402),
            user_id: MEMBER,
            offer_id: ALPHA,
            orderId: 'ORD-7011',
            status: 'pending',
          },
        ]);
        await replay(
          '13-save-is-refused-for-a-claim-stored-under-the-legacy-order-id-field',
          claim(ALPHA, 'ORD-7011'),
        );
      });

      it('14-save-is-refused-for-an-approved-claim-of-the-order', async () => {
        await insertClaims([
          claimRow(1_700_300_403, MEMBER, 'ORD-7012', { status: 'approved' }),
        ]);
        await replay(
          '14-save-is-refused-for-an-approved-claim-of-the-order',
          claim(ALPHA, 'ORD-7012'),
        );
      });

      it('15-save-is-not-refused-for-an-order-another-member-claimed', async () => {
        await insertClaims([claimRow(1_700_300_404, OTHER_MEMBER, 'ORD-7013')]);
        await replay(
          '15-save-is-not-refused-for-an-order-another-member-claimed',
          claim(ALPHA, 'ORD-7013'),
        );
      });

      it('16-save-again-after-a-rejected-claim-of-the-same-order-meets-the-unique-dedupe-key', async () => {
        await insertClaims([
          claimRow(1_700_300_405, MEMBER, 'ORD-7014', {
            status: 'rejected',
            dedupe_key: buildMissionOrderDedupeKey(
              MEMBER.toHexString(),
              ALPHA.toHexString(),
              'ORD-7014',
            ),
          }),
        ]);
        await replay(
          '16-save-again-after-a-rejected-claim-of-the-same-order-meets-the-unique-dedupe-key',
          claim(ALPHA, 'ORD-7014'),
        );
      });

      it('17-save-after-a-rejected-claim-of-the-same-order-at-another-offer-is-saved', async () => {
        await insertClaims([
          claimRow(1_700_300_406, MEMBER, 'ORD-7015', {
            status: 'rejected',
            offer_id: BRAVO,
            dedupe_key: buildMissionOrderDedupeKey(
              MEMBER.toHexString(),
              BRAVO.toHexString(),
              'ORD-7015',
            ),
          }),
        ]);
        await replay(
          '17-save-after-a-rejected-claim-of-the-same-order-at-another-offer-is-saved',
          claim(ALPHA, 'ORD-7015'),
        );
      });

      it('18-save-names-the-tracked-order-when-an-open-claim-of-it-exists-too', async () => {
        await insertClaims([claimRow(1_700_300_407, MEMBER, 'ORD-7001')]);
        await replay(
          '18-save-names-the-tracked-order-when-an-open-claim-of-it-exists-too',
          claim(ALPHA, 'ORD-7001'),
        );
      });
    });

    describe('POST /offer/saveMissingOrder: each store failure', () => {
      it('19-save-with-the-offer-read-down', () =>
        storeDown(
          model('Offer'),
          'findById',
          replay,
          '19-save-with-the-offer-read-down',
          claim(ALPHA, 'ORD-7301'),
        ));

      it('20-save-with-the-member-read-down', () =>
        storeDown(
          model('User'),
          'findOne',
          replay,
          '20-save-with-the-member-read-down',
          claim(ALPHA, 'ORD-7302'),
        ));

      it('21-save-with-the-conversion-read-down', () =>
        storeDown(
          model('Conversion'),
          'find',
          replay,
          '21-save-with-the-conversion-read-down',
          claim(ALPHA, 'ORD-7303'),
        ));

      it('22-save-with-the-open-claim-read-down', () =>
        storeDown(
          model('MissionOrder'),
          'findOne',
          replay,
          '22-save-with-the-open-claim-read-down',
          claim(ALPHA, 'ORD-7304'),
        ));

      it('23-save-with-the-insert-down', () =>
        storeDown(
          model('MissionOrder').prototype,
          'save',
          replay,
          '23-save-with-the-insert-down',
          claim(ALPHA, 'ORD-7305'),
        ));
    });

    describe('POST /offer/missing-order: the list', () => {
      beforeEach(async () => {
        await insertClaims(LIST_WORLD);
      });

      it('24-list-shows-every-claim-of-the-member-and-none-of-another-member', () =>
        replay(
          '24-list-shows-every-claim-of-the-member-and-none-of-another-member',
          list(),
        ));

      it('25-list-pages-by-skip-and-limit', () =>
        replay('25-list-pages-by-skip-and-limit', list({ page: 2, limit: 4 })));

      it('26-list-past-the-last-page-is-empty-and-reads-no-offer-or-member', () =>
        replay(
          '26-list-past-the-last-page-is-empty-and-reads-no-offer-or-member',
          list({ page: 9, limit: 10 }),
        ));

      it.each([
        ['27-list-only-pending-claims', { status: 'pending' }],
        ['28-list-only-under-review-claims', { status: 'under_review' }],
        ['29-list-only-approved-claims', { status: 'approved' }],
        ['30-list-only-rejected-claims', { status: 'rejected' }],
        ['31-list-ignores-a-status-that-is-not-one', { status: 'paid' }],
      ] as Array<[string, Row]>)('%s', (name, filters) =>
        replay(name, list(filters)),
      );

      it.each([
        [
          '32-list-purchases-from-a-date-on',
          { dateFrom: '2026-11-05T00:00:00.000Z' },
        ],
        [
          '33-list-purchases-up-to-a-date',
          { dateTo: '2026-11-05T00:00:00.000Z' },
        ],
        [
          '34-list-purchases-between-two-dates',
          {
            dateFrom: '2026-11-05T00:00:00.000Z',
            dateTo: '2026-11-10T00:00:00.000Z',
          },
        ],
        [
          '35-list-drops-a-date-that-is-not-a-date',
          { dateFrom: 'last tuesday', dateTo: 'tomorrow-ish' },
        ],
      ] as Array<[string, Row]>)('%s', (name, filters) =>
        replay(name, list(filters)),
      );

      it('36-list-search-reaches-the-legacy-order-id-field', () =>
        replay(
          '36-list-search-reaches-the-legacy-order-id-field',
          list({ search: 'LEGACY' }),
        ));

      it('37-list-search-ignores-case-and-matches-inside-the-id', () =>
        replay(
          '37-list-search-ignores-case-and-matches-inside-the-id',
          list({ search: 'rd-710' }),
        ));

      it('38-list-search-reads-regex-characters-as-text', () =>
        replay(
          '38-list-search-reads-regex-characters-as-text',
          list({ search: '.*(' }),
        ));

      it('39-list-search-does-not-let-a-dot-stand-for-any-character', () =>
        replay(
          '39-list-search-does-not-let-a-dot-stand-for-any-character',
          list({ search: 'ORD.7101' }),
        ));

      it('40-list-search-for-another-members-order-finds-nothing', () =>
        replay(
          '40-list-search-for-another-members-order-finds-nothing',
          list({ search: 'OTHER' }),
        ));

      it('41-list-claims-whose-offer-is-not-stored-null-absent-or-hex-text', () =>
        replay(
          '41-list-claims-whose-offer-is-not-stored-null-absent-or-hex-text',
          list({ search: 'GHOST' }),
        ));

      it('42-list-fails-the-whole-page-for-a-claim-whose-offer-id-is-not-an-id', async () => {
        await insertClaims([NOT_AN_ID_CLAIM]);
        await replay(
          '42-list-fails-the-whole-page-for-a-claim-whose-offer-id-is-not-an-id',
          list({ search: 'GHOST-4' }),
        );
      });

      it('48-list-a-claim-whose-offer-id-is-an-array-names-each-element-once-with-the-ids-beside-it', async () => {
        await insertClaims([
          claimRow(1_700_300_331, MEMBER, 'SHAPE-ARRAY', {
            offer_id: [BRAVO, ALPHA],
          }),
          claimRow(1_700_300_332, MEMBER, 'SHAPE-PLAIN', { offer_id: ALPHA }),
        ]);
        await replay(
          '48-list-a-claim-whose-offer-id-is-an-array-names-each-element-once-with-the-ids-beside-it',
          list({ search: 'SHAPE' }),
        );
      });

      it('49-list-a-claim-whose-offer-id-is-an-empty-array-reads-no-offer', async () => {
        await insertClaims([
          claimRow(1_700_300_333, MEMBER, 'SHAPE-EMPTY', { offer_id: [] }),
        ]);
        await replay(
          '49-list-a-claim-whose-offer-id-is-an-empty-array-reads-no-offer',
          list({ search: 'SHAPE' }),
        );
      });

      it('50-list-a-claim-whose-offer-id-is-an-object-holding-an-id-names-that-id', async () => {
        await insertClaims([
          claimRow(1_700_300_334, MEMBER, 'SHAPE-OBJECT', {
            offer_id: { _id: ALPHA },
          }),
          claimRow(1_700_300_335, MEMBER, 'SHAPE-PLAIN', { offer_id: ALPHA }),
        ]);
        await replay(
          '50-list-a-claim-whose-offer-id-is-an-object-holding-an-id-names-that-id',
          list({ search: 'SHAPE' }),
        );
      });

      it('51-list-fails-the-whole-page-for-two-objects-that-hold-no-id', async () => {
        await insertClaims([
          claimRow(1_700_300_336, MEMBER, 'SHAPE-ONE', { offer_id: { a: 1 } }),
          claimRow(1_700_300_337, MEMBER, 'SHAPE-TWO', { offer_id: { a: 1 } }),
        ]);
        await replay(
          '51-list-fails-the-whole-page-for-two-objects-that-hold-no-id',
          list({ search: 'SHAPE' }),
        );
      });

      it('43-list-a-member-with-no-user-row', async () => {
        caller.sub = NO_USER_ROW.toHexString();
        await insertClaims([claimRow(1_700_300_321, NO_USER_ROW, 'ORD-7120')]);
        await replay('43-list-a-member-with-no-user-row', list());
      });

      it('44-list-with-the-claim-read-down', () =>
        storeDown(
          model('MissionOrder'),
          'find',
          replay,
          '44-list-with-the-claim-read-down',
          list(),
        ));

      it('45-list-with-the-offer-lookup-down', () =>
        storeDown(
          model('Offer'),
          'find',
          replay,
          '45-list-with-the-offer-lookup-down',
          list(),
        ));

      it('46-list-with-the-member-lookup-down', () =>
        storeDown(
          model('User'),
          'find',
          replay,
          '46-list-with-the-member-lookup-down',
          list(),
        ));

      it('47-list-with-the-count-down', () =>
        storeDown(
          model('MissionOrder'),
          'countDocuments',
          replay,
          '47-list-with-the-count-down',
          list(),
        ));
    });
  },
);
