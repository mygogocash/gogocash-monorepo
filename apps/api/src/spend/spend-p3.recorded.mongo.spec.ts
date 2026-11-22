import { Module } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';

import { CountriesService } from 'src/countries/countries.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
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

import {
  asCallerSub,
  pinSpendObjectIds,
  withStepEnv,
  type SpendP3StepOptions,
} from './testing/spend-p3-recording-kit';
import { SpendModule } from './spend.module';

/**
 * #6404 Part 3 (recordings only): the eight member HTTP routes that call
 * `SpendService` before the module moves behind the data-access layer.
 *
 * Routes in scope (not import, bank-link, slip-read, or callbacks):
 * - GET  /spend/summary
 * - GET  /spend/months
 * - GET  /spend/txs
 * - POST /spend/txs
 * - PATCH /spend/txs/:id
 * - DELETE /spend/txs/:id
 * - GET  /spend/categories
 * - POST /spend/categories
 *
 * `SpendController.summary` also calls `SpendImportService.countSucceeded`;
 * driver commands on `spend_import_jobs` are recorded for that read only.
 *
 * Each step seeds its own rows (users, chrome, product access, offers, spend
 * data) so it can run alone. The step clock is 12:00 UTC on 15 Nov 2026 plus
 * the step number in minutes (accesstrade #6711 pattern). `process.env` is
 * restored after every step that touches it. Decoy rows sit beside every list
 * predicate; the list cap is pinned with limit+1 seeded rows.
 */
@Module({
  imports: [LegalDocumentModule, SpendModule],
})
class SpendP3RecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const MONTH = '2026-11';

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

const MEMBER = idAt(1_700_300_001);
const VN_MEMBER = idAt(1_700_300_002);
const OTHER_MEMBER = idAt(1_700_300_003);
const EMPTY_MEMBER = idAt(1_700_300_004);
const MISSING_USER = idAt(1_700_300_099);

const SHOPEE_OFFER = idAt(1_700_300_010);
const WALLET_CASH = idAt(1_700_300_020);
const CATEGORY_FOOD = idAt(1_700_300_021);
const CATEGORY_MUSIC = idAt(1_700_300_022);
const TX_MANUAL = idAt(1_700_300_030);
const TX_AUTOLOG = idAt(1_700_300_031);
const TX_OTHER = idAt(1_700_300_032);
const TX_DELETE = idAt(1_700_300_033);
const IMPORT_JOB_A = idAt(1_700_300_040);
const IMPORT_JOB_B = idAt(1_700_300_041);

const COMMAND_COLLECTIONS = [
  'users',
  'product_access',
  'product_access_grants',
  'market_app_chrome',
  'offers',
  'spend_txs',
  'spend_categories',
  'spend_wallets',
  'spend_import_jobs',
] as const;

const BOOTSTRAP_WORK: Array<[object, string]> = [
  [CountriesService.prototype, 'seedCompiledCountries'],
];

const RECORDED_ENV = {
  SPEND_ALLOWLIST_USER_IDS: undefined,
  E2E_DISABLE_RATE_LIMIT: '1',
};

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const patch = (path: string, body: unknown): RecordedRequest => ({
  method: 'PATCH',
  path,
  body,
});
const del = (path: string): RecordedRequest => ({ method: 'DELETE', path });

const summary = (month = MONTH) => get(`/spend/summary?month=${month}`);
const listTxs = (month = MONTH) => get(`/spend/txs?month=${month}`);

const addTx = (body: unknown) => post('/spend/txs', body);

const TRACKED_ID_COLLECTIONS = [
  'spend_wallets',
  'spend_categories',
  'spend_txs',
] as const;

const NEW_ROW_ID_PLACEHOLDER: Record<
  (typeof TRACKED_ID_COLLECTIONS)[number],
  string
> = {
  spend_wallets: '<new wallet>',
  spend_categories: '<new category>',
  spend_txs: '<new tx>',
};

async function idsIn(
  connection: Connection,
  collection: string,
): Promise<Set<string>> {
  const rows = await connection
    .collection(collection)
    .find({}, { projection: { _id: 1 } })
    .toArray();
  return new Set(rows.map((row) => String(row._id)));
}

async function snapshotSpendIds(
  connection: Connection,
): Promise<Map<string, Set<string>>> {
  const map = new Map<string, Set<string>>();
  for (const collection of TRACKED_ID_COLLECTIONS) {
    map.set(collection, await idsIn(connection, collection));
  }
  return map;
}

function replaceNewSpendIds(
  text: string,
  before: Map<string, Set<string>>,
  after: Map<string, Set<string>>,
): string {
  for (const collection of TRACKED_ID_COLLECTIONS) {
    const placeholder = NEW_ROW_ID_PLACEHOLDER[collection];
    const was = before.get(collection) ?? new Set<string>();
    for (const id of after.get(collection) ?? []) {
      if (!was.has(id)) text = text.split(id).join(placeholder);
    }
  }
  return text;
}

/**
 * MongoDB mints `_id` on upserted wallet and category rows; name those ids so
 * a step replays across runs and time zones (support-chat pattern, #6468).
 */
function nameServerMintedSpendIds(
  connection: () => Connection,
  inner: EffectSource,
): EffectSource {
  let before = new Map<string, Set<string>>();
  return {
    begin: async () => {
      before = await snapshotSpendIds(connection());
      await inner.begin();
    },
    end: async () => {
      const after = await snapshotSpendIds(connection());
      const text = replaceNewSpendIds(
        JSON.stringify(await inner.end()),
        before,
        after,
      );
      return JSON.parse(text) as unknown;
    },
  };
}

type Row = Record<string, unknown>;

function userRow(id: Types.ObjectId, market: string, name: string): Row {
  const slug = name.toLowerCase().replace(/\s+/g, '-');
  return {
    _id: id,
    id_firebase: `recorded-${slug}`,
    username: slug,
    name,
    email: `${slug}@example.com`,
    market,
  };
}

async function seedAccessAndChrome(connection: Connection): Promise<void> {
  await connection.collection('product_access').deleteMany({});
  await connection.collection('product_access').insertOne({
    product: 'spend',
    mode: 'everyone',
    updatedBy: 'recorded-spend-p3',
    updatedAt: RECORDED_AT,
  });
  await connection.collection('market_app_chrome').deleteMany({
    slot: 'feature.spend',
  });
  await connection.collection('market_app_chrome').insertMany([
    {
      market: 'TH',
      slot: 'feature.spend',
      destination: 'live',
      updated_at: RECORDED_AT,
      updated_by: 'recorded-spend-p3',
    },
    {
      market: 'VN',
      slot: 'feature.spend',
      destination: 'hidden',
      updated_at: RECORDED_AT,
      updated_by: 'recorded-spend-p3',
    },
  ]);
}

async function seedUsers(connection: Connection): Promise<void> {
  await connection.collection('users').deleteMany({});
  await connection
    .collection('users')
    .insertMany([
      userRow(MEMBER, 'TH', 'Recorded Member'),
      userRow(VN_MEMBER, 'VN', 'Vietnam Member'),
      userRow(OTHER_MEMBER, 'TH', 'Other Member'),
      userRow(EMPTY_MEMBER, 'TH', 'Empty Member'),
    ]);
}

async function seedOffer(connection: Connection): Promise<void> {
  await connection.collection('offers').deleteMany({});
  await connection.collection('offers').insertOne({
    _id: SHOPEE_OFFER,
    source: 'involve',
    offer_id: 9031,
    merchant_id: 90377,
    offer_name: 'Shopee',
    offer_name_display: 'Shopee',
    lookup_value: 'shopee',
    commission_store: '7%',
    product_type: [],
    countries_iso: ['TH'],
    is_global: false,
    disabled: false,
    status: 'approved',
    partner_availability: 'available',
    cashback_allowed: true,
  });
}

async function clearSpendData(connection: Connection): Promise<void> {
  await Promise.all([
    connection.collection('spend_txs').deleteMany({}),
    connection.collection('spend_categories').deleteMany({}),
    connection.collection('spend_wallets').deleteMany({}),
    connection.collection('spend_import_jobs').deleteMany({}),
  ]);
}

async function seedSummaryFixtures(connection: Connection): Promise<void> {
  await clearSpendData(connection);
  await connection.collection('spend_wallets').insertOne({
    _id: WALLET_CASH,
    user_id: MEMBER,
    name: 'Cash',
    kind: 'cash',
    currency: 'THB',
    source: 'manual',
    import_id: null,
  });
  await connection.collection('spend_categories').insertMany([
    {
      _id: CATEGORY_FOOD,
      user_id: MEMBER,
      name: 'Food',
      type: 'expense',
      source: 'manual',
    },
    {
      _id: CATEGORY_MUSIC,
      user_id: MEMBER,
      name: 'Cashback',
      type: 'income',
      source: 'manual',
    },
  ]);
  await connection.collection('spend_txs').insertMany([
    {
      _id: TX_MANUAL,
      user_id: MEMBER,
      wallet_id: WALLET_CASH,
      category_id: CATEGORY_FOOD,
      type: 'expense',
      amount_minor: 25_000,
      occurred_on: '2026-11-10',
      note: 'lunch',
      merchant: 'Shopee',
      tags: [],
      source: 'manual',
      import_id: null,
      external_ref: '',
      fingerprint: `manual:${TX_MANUAL.toHexString()}`,
    },
    {
      _id: TX_AUTOLOG,
      user_id: MEMBER,
      wallet_id: WALLET_CASH,
      category_id: CATEGORY_MUSIC,
      type: 'income',
      amount_minor: 1_500,
      occurred_on: '2026-11-12',
      note: 'cashback:C-1',
      merchant: 'Shopee',
      tags: [],
      source: 'autolog',
      import_id: null,
      external_ref: 'C-1',
      fingerprint: 'autolog:seed:1',
    },
    {
      _id: TX_OTHER,
      user_id: OTHER_MEMBER,
      wallet_id: WALLET_CASH,
      category_id: CATEGORY_FOOD,
      type: 'expense',
      amount_minor: 9_900,
      occurred_on: '2026-11-05',
      note: 'decoy',
      merchant: 'Other shop',
      tags: [],
      source: 'manual',
      import_id: null,
      external_ref: '',
      fingerprint: `manual:${TX_OTHER.toHexString()}`,
    },
  ]);
  await connection.collection('spend_import_jobs').insertMany([
    {
      _id: IMPORT_JOB_A,
      user_id: MEMBER,
      mapper: 'csv_generic',
      import_hash: 'hash-a',
      status: 'succeeded',
      error_code: null,
      parsed_sum_minor: 1,
      file_sum_minor: 1,
      row_ok: 1,
      row_reject: 0,
    },
    {
      _id: IMPORT_JOB_B,
      user_id: MEMBER,
      mapper: 'csv_generic',
      import_hash: 'hash-b',
      status: 'succeeded',
      error_code: null,
      parsed_sum_minor: 2,
      file_sum_minor: 2,
      row_ok: 2,
      row_reject: 0,
    },
    {
      _id: idAt(1_700_300_042),
      user_id: MEMBER,
      mapper: 'csv_generic',
      import_hash: 'hash-c',
      status: 'failed',
      error_code: 'PARSE_ABORTED',
      parsed_sum_minor: 0,
      file_sum_minor: 0,
      row_ok: 0,
      row_reject: 0,
    },
  ]);
}

/** Pins `listTxs` at limit 200 when 201 rows exist in the month. */
async function seedTxListLimitPlusOne(connection: Connection): Promise<void> {
  await seedSummaryFixtures(connection);
  const rows = [];
  for (let index = 0; index < 201; index += 1) {
    const oid = idAt(1_700_300_100 + index);
    rows.push({
      _id: oid,
      user_id: MEMBER,
      wallet_id: WALLET_CASH,
      category_id: CATEGORY_FOOD,
      type: 'expense',
      amount_minor: 100 + index,
      occurred_on: '2026-11-01',
      note: `bulk-${index}`,
      merchant: '',
      tags: [],
      source: 'manual',
      import_id: null,
      external_ref: '',
      fingerprint: `manual:bulk-${index}`,
    });
  }
  await connection.collection('spend_txs').insertMany(rows);
}

function effectsFor(connection: () => Connection) {
  const wrap = (source: EffectSource) =>
    nameServerMintedSpendIds(connection, source);
  return {
    warnings: loggerWarningLog(),
    commands: wrap(mongoCommandLog(connection, COMMAND_COLLECTIONS)),
    spend_txs: wrap(changedRowsIn(connection, 'spend_txs')),
    spend_categories: wrap(changedRowsIn(connection, 'spend_categories')),
    spend_wallets: wrap(changedRowsIn(connection, 'spend_wallets')),
  };
}

function storeDownAround(
  getConnection: () => Connection,
  modelName: string,
  method: 'find' | 'findOne' | 'countDocuments' | 'findOneAndUpdate' | 'create',
): (go: () => Promise<void>) => Promise<void> {
  return async (go) => {
    const spy = jest
      .spyOn(getConnection().model(modelName), method)
      .mockImplementation(() => {
        throw new Error('mongo down');
      });
    try {
      await go();
    } finally {
      spy.mockRestore();
    }
  };
}

describeLocalMongo(
  'spend member routes, recorded responses (#6404 Part 3)',
  () => {
    jest.setTimeout(180_000);
    const caller = { sub: MEMBER.toHexString() };
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    const started = useRecordedApp('spend-p3', baseMongoUri!, {
      modules: [SpendP3RecordedModule],
      guards: [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      effects: effectsFor(() => connection()),
    });
    connection = started.connection;
    const { replay } = started;

    beforeAll(async () => {
      await seedAccessAndChrome(connection());
      await seedUsers(connection());
      await seedOffer(connection());
    });

    async function runStep(
      name: string,
      req: RecordedRequest,
      opts: SpendP3StepOptions = {},
    ): Promise<void> {
      await withStepEnv(RECORDED_ENV, async () => {
        pinSpendObjectIds();
        await clearSpendData(connection());
        if (opts.seed) await opts.seed();
        const sub = opts.sub ?? MEMBER.toHexString();
        await asCallerSub(caller, sub, async () => {
          const go = () => replay(name, req);
          await (opts.around ? opts.around(go) : go());
        });
      });
    }

    const step = (
      name: string,
      req: RecordedRequest,
      opts: SpendP3StepOptions = {},
    ) => it(name, () => runStep(name, req, opts));

    const UNAUTHORIZED_ROUTES: Array<[string, RecordedRequest]> = [
      ['01-guest-summary-unauthorized', summary()],
      ['02-guest-months-unauthorized', get('/spend/months')],
      ['03-guest-txs-unauthorized', listTxs()],
      [
        '04-guest-add-unauthorized',
        addTx({
          amount_minor: 100,
          type: 'expense',
          occurred_on: '2026-11-01',
          category: 'Food',
        }),
      ],
      [
        '05-guest-patch-unauthorized',
        patch('/spend/txs/not-an-id', { note: 'x' }),
      ],
      ['06-guest-delete-unauthorized', del(`/spend/txs/${TX_MANUAL}`)],
      ['07-guest-categories-unauthorized', get('/spend/categories')],
      [
        '08-guest-create-category-unauthorized',
        post('/spend/categories', { name: 'Pets', type: 'expense' }),
      ],
    ];

    describe('without an authenticated subject', () => {
      it.each(UNAUTHORIZED_ROUTES)('%s', (name, req) =>
        runStep(name, req, { sub: '' }),
      );
    });

    const DENIED_ROUTES: Array<[string, RecordedRequest]> = [
      ['09-denied-vn-summary', summary()],
      ['10-denied-vn-months', get('/spend/months')],
      ['11-denied-vn-txs', listTxs()],
      [
        '12-denied-vn-add',
        addTx({
          amount_minor: 100,
          type: 'expense',
          occurred_on: '2026-11-01',
          category: 'Food',
        }),
      ],
      [
        '13-denied-vn-patch',
        patch(`/spend/txs/${TX_MANUAL.toHexString()}`, { note: 'n' }),
      ],
      ['14-denied-vn-delete', del(`/spend/txs/${TX_MANUAL.toHexString()}`)],
      ['15-denied-vn-categories', get('/spend/categories')],
      [
        '16-denied-vn-create-category',
        post('/spend/categories', { name: 'Pets', type: 'expense' }),
      ],
    ];

    describe('when GoGoSpend is off in Vietnam', () => {
      it.each(DENIED_ROUTES)('%s', (name, req) =>
        runStep(name, req, { sub: VN_MEMBER.toHexString() }),
      );
    });

    describe('allowed Thailand member', () => {
      step('17-summary-empty', summary());

      step('18-summary-found', summary(), {
        seed: () => seedSummaryFixtures(connection()),
      });

      step('19-summary-store-tx-failure', summary(), {
        around: storeDownAround(connection, 'SpendTx', 'find'),
      });

      step('20-summary-store-offer-failure', summary(), {
        seed: () => seedSummaryFixtures(connection()),
        around: storeDownAround(connection, 'Offer', 'find'),
      });

      step('21-summary-store-import-count-failure', summary(), {
        seed: () => seedSummaryFixtures(connection()),
        around: storeDownAround(connection, 'SpendImportJob', 'countDocuments'),
      });

      step('22-months-empty', get('/spend/months'));

      step('23-months-found', get('/spend/months'), {
        seed: () => seedSummaryFixtures(connection()),
      });

      step('24-months-store-failure', get('/spend/months'), {
        around: storeDownAround(connection, 'SpendTx', 'find'),
      });

      step('25-txs-empty', listTxs());

      step('26-txs-found-missed-cashback', listTxs(), {
        seed: () => seedSummaryFixtures(connection()),
      });

      step('27-txs-store-failure', listTxs(), {
        around: storeDownAround(connection, 'SpendTx', 'find'),
      });

      step(
        '28-add-manual-expense',
        addTx({
          amount_minor: 6_500,
          type: 'expense',
          occurred_on: '2026-11-01',
          category: 'Coffee',
          wallet_name: 'Cash',
          note: 'latte',
          merchant: 'Cafe',
        }),
      );

      step(
        '29-add-invalid-body',
        addTx({
          amount_minor: 0,
          type: 'expense',
          occurred_on: '2026-11-01',
          category: 'Food',
        }),
      );

      step(
        '30-add-autolog-collapses-duplicate',
        addTx({
          amount_minor: 1_250,
          type: 'income',
          occurred_on: '2026-08-01',
          category: 'Cashback',
          merchant: 'Shopee',
          source: 'autolog',
        }),
        {
          seed: async () => {
            await connection().collection('spend_wallets').insertOne({
              _id: WALLET_CASH,
              user_id: MEMBER,
              name: 'Cash',
              kind: 'cash',
              currency: 'THB',
              source: 'manual',
              import_id: null,
            });
            await connection().collection('spend_categories').insertOne({
              _id: CATEGORY_FOOD,
              user_id: MEMBER,
              name: 'Shopping',
              type: 'expense',
              source: 'manual',
            });
            await connection()
              .collection('spend_txs')
              .insertOne({
                _id: idAt(1_700_300_050),
                user_id: MEMBER,
                wallet_id: WALLET_CASH,
                category_id: CATEGORY_FOOD,
                type: 'expense',
                amount_minor: 1_250,
                occurred_on: '2026-08-01',
                note: '',
                merchant: 'Shopee',
                tags: [],
                source: 'manual',
                import_id: null,
                external_ref: '',
                fingerprint: 'manual:autolog-dup-seed',
              });
          },
        },
      );

      step(
        '31-add-store-wallet-failure',
        addTx({
          amount_minor: 100,
          type: 'expense',
          occurred_on: '2026-11-02',
          category: 'Food',
        }),
        {
          around: storeDownAround(
            connection,
            'SpendWallet',
            'findOneAndUpdate',
          ),
        },
      );

      step(
        '32-add-store-category-failure',
        addTx({
          amount_minor: 100,
          type: 'expense',
          occurred_on: '2026-11-02',
          category: 'Food',
        }),
        {
          around: storeDownAround(
            connection,
            'SpendCategory',
            'findOneAndUpdate',
          ),
        },
      );

      step(
        '33-add-store-create-failure',
        addTx({
          amount_minor: 100,
          type: 'expense',
          occurred_on: '2026-11-02',
          category: 'Food',
        }),
        { around: storeDownAround(connection, 'SpendTx', 'create') },
      );

      step(
        '34-patch-category-and-note',
        patch(`/spend/txs/${TX_MANUAL.toHexString()}`, {
          category: 'Travel',
          note: 'taxi',
        }),
        { seed: () => seedSummaryFixtures(connection()) },
      );

      step(
        '35-patch-amount-locked-autolog',
        patch(`/spend/txs/${TX_AUTOLOG.toHexString()}`, {
          amount_minor: 9_999,
        }),
        { seed: () => seedSummaryFixtures(connection()) },
      );

      step('36-patch-invalid-id', patch('/spend/txs/not-an-id', { note: 'x' }));

      step(
        '37-patch-other-member-decoy',
        patch(`/spend/txs/${TX_OTHER.toHexString()}`, { note: 'stolen' }),
        { seed: () => seedSummaryFixtures(connection()) },
      );

      step(
        '38-patch-bad-amount',
        patch(`/spend/txs/${TX_MANUAL.toHexString()}`, { amount_minor: 0 }),
        { seed: () => seedSummaryFixtures(connection()) },
      );

      step(
        '39-patch-store-failure',
        patch(`/spend/txs/${TX_MANUAL.toHexString()}`, { note: 'x' }),
        {
          seed: () => seedSummaryFixtures(connection()),
          around: storeDownAround(connection, 'SpendTx', 'findOne'),
        },
      );

      step('40-delete-found', del(`/spend/txs/${TX_DELETE.toHexString()}`), {
        seed: async () => {
          await connection().collection('spend_wallets').insertOne({
            _id: WALLET_CASH,
            user_id: MEMBER,
            name: 'Cash',
            kind: 'cash',
            currency: 'THB',
            source: 'manual',
            import_id: null,
          });
          await connection().collection('spend_categories').insertOne({
            _id: CATEGORY_FOOD,
            user_id: MEMBER,
            name: 'Food',
            type: 'expense',
            source: 'manual',
          });
          await connection()
            .collection('spend_txs')
            .insertOne({
              _id: TX_DELETE,
              user_id: MEMBER,
              wallet_id: WALLET_CASH,
              category_id: CATEGORY_FOOD,
              type: 'expense',
              amount_minor: 1_000,
              occurred_on: '2026-11-03',
              note: '',
              merchant: '',
              tags: [],
              source: 'manual',
              import_id: null,
              external_ref: '',
              fingerprint: `manual:${TX_DELETE.toHexString()}`,
            });
        },
      });

      step(
        '41-delete-not-found',
        del(`/spend/txs/${MISSING_USER.toHexString()}`),
      );

      step(
        '42-delete-other-member-decoy',
        del(`/spend/txs/${TX_OTHER.toHexString()}`),
        { seed: () => seedSummaryFixtures(connection()) },
      );

      step(
        '43-delete-store-failure',
        del(`/spend/txs/${TX_MANUAL.toHexString()}`),
        {
          seed: () => seedSummaryFixtures(connection()),
          around: storeDownAround(connection, 'SpendTx', 'findOne'),
        },
      );

      step('44-categories-empty', get('/spend/categories'), {
        sub: EMPTY_MEMBER.toHexString(),
      });

      step('45-categories-found', get('/spend/categories'), {
        seed: () => seedSummaryFixtures(connection()),
      });

      step('46-categories-store-failure', get('/spend/categories'), {
        around: storeDownAround(connection, 'SpendCategory', 'find'),
      });

      step(
        '47-create-category-new',
        post('/spend/categories', {
          name: 'Music',
          type: 'expense',
          emoji: '🎵',
          hue: '#9B7EDB',
        }),
      );

      step(
        '48-create-category-upsert-over-tx-category',
        post('/spend/categories', {
          name: 'Food',
          type: 'expense',
          emoji: '🍜',
          hue: '#F4A261',
        }),
        { seed: () => seedSummaryFixtures(connection()) },
      );

      step(
        '49-create-invalid-hue',
        post('/spend/categories', {
          name: 'Music',
          type: 'expense',
          hue: '#000000',
        }),
      );

      step(
        '50-create-invalid-emoji',
        post('/spend/categories', {
          name: 'Music',
          type: 'expense',
          emoji: 'Music',
        }),
      );

      step(
        '51-create-empty-name',
        post('/spend/categories', { name: '   ', type: 'expense' }),
      );

      step(
        '52-create-store-failure',
        post('/spend/categories', { name: 'Pets', type: 'expense' }),
        {
          around: storeDownAround(
            connection,
            'SpendCategory',
            'findOneAndUpdate',
          ),
        },
      );

      step('53-missing-user-summary-404', summary(), {
        sub: MISSING_USER.toHexString(),
      });

      step('54-txs-list-cap-at-200-with-201-seeded', listTxs(), {
        seed: () => seedTxListLimitPlusOne(connection()),
      });
    });
  },
);
