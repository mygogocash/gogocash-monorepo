import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import mongoose, { type Connection, type Types } from 'mongoose';
import request from 'supertest';

import { AdminActivityEvent } from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { adminSliceAppOptions } from 'src/test-support/admin-slice';
import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  bootProgress,
  withBootBudget,
  RECORDED_BOOT_BUDGET_MS,
} from 'src/test-support/recorded-boot';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';
import {
  startRecordedApp,
  type BootHandles,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { PostgresSearchTermsAdapter } from './search-terms.postgres.adapter';
import { SearchTermsPort } from './search-terms.port';
import { SearchBlacklist } from './schemas/blacklist.schema';
import { FeaturedSearchTerm } from './schemas/featured-term.schema';
import {
  RECORDING_ADMIN,
  SEEDED_AT,
  STEP_BASE,
  asCaller,
  defined,
  failStoreCalls,
  failing,
  fixedId,
  numberedSteps,
  pinObjectIds,
  replaceRows,
  rowChanges,
  seededHoursLater,
  setStepClock,
  type Around,
  type Row,
  type StepOf,
} from './testing/search-recording-kit';
import { SearchRecordedModule } from './testing/search-recorded.module';

/**
 * #6417 Part 4b: the search-terms recordings replayed with `SearchTermsPort`
 * on PostgreSQL. Activity, `SearchRulesPort` and `Offer` stay on MongoDB.
 *
 * Compared, byte for byte, with the files
 * `search-terms.recorded.mongo.spec.ts` uses: the response, and
 * `effects.rows.admin_activity_events`. Not compared: `effects.commands`,
 * the `featuredsearchterms` and `searchblacklists` row diffs, and log lines
 * that are MongoDB or Mongoose driver text (`E11000`, `Path \`term\` is
 * required`, `ValidationError`, `MongoServerError`). A PostgreSQL unique
 * violation is the same kind of line and is not compared either.
 *
 * Left out, because a Mongoose spy or a Mongo delete cannot reach this
 * adapter. The contract spec pins the store refusal and the row deleted
 * between the read and the write:
 * - 300-term-list-read-fails-and-answers-500 (`find`)
 * - 301-create-term-save-fails-and-nothing-is-written (`create`)
 * - 303-reorder-write-fails-and-nothing-is-written (`bulkWrite`)
 * - 305-update-term-first-read-fails-and-nothing-is-written (`findById`)
 * - 306-update-term-write-fails-and-no-audit-row-is-written (`findByIdAndUpdate`)
 * - 308-delete-term-first-read-fails-and-nothing-is-deleted (`findById`)
 * - 309-delete-term-delete-fails-and-no-audit-row-is-written (`findByIdAndDelete`)
 * - 311-entry-list-read-fails-and-answers-500 (`find`)
 * - 312-create-entry-save-fails-and-nothing-is-written (`create`)
 * - 314-delete-entry-first-read-fails-and-nothing-is-deleted (`findById`)
 * - 315-delete-entry-delete-fails-and-no-audit-row-is-written (`findByIdAndDelete`)
 * - 317-import-write-fails-and-nothing-is-written (`bulkWrite`)
 * - 320-term-deleted-between-the-read-and-the-update-answers-an-empty-body-and-writes-no-audit-row
 */
externalPostgresConfigured();

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const skipReason: string | null = !baseMongoUri
  ? 'no real MongoDB: QA_LOCAL_MONGO_URI is not a loopback URI (use npm run test:mongo)'
  : ((reason) => (reason === null ? null : `no PostgreSQL: ${reason}`))(
      postgresTestSkipReason(),
    );
const describeBoth = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[search-terms recorded postgres spec] skipped: ${skipReason}`);
}

const DIR = path.resolve(
  __dirname,
  '../../test-support/recorded/admin-search-terms',
);
const TRANSPORT = new Set(['connection', 'date', 'keep-alive']);
const DRIVER_LOG =
  /E11000|Path `term` is required|ValidationError|MongoServerError|duplicate key|23505|unique constraint|P2010/i;

const LEFT_OUT = new Set([
  '300-term-list-read-fails-and-answers-500',
  '301-create-term-save-fails-and-nothing-is-written',
  '303-reorder-write-fails-and-nothing-is-written',
  '305-update-term-first-read-fails-and-nothing-is-written',
  '306-update-term-write-fails-and-no-audit-row-is-written',
  '308-delete-term-first-read-fails-and-nothing-is-deleted',
  '309-delete-term-delete-fails-and-no-audit-row-is-written',
  '311-entry-list-read-fails-and-answers-500',
  '312-create-entry-save-fails-and-nothing-is-written',
  '314-delete-entry-first-read-fails-and-nothing-is-deleted',
  '315-delete-entry-delete-fails-and-no-audit-row-is-written',
  '317-import-write-fails-and-nothing-is-written',
  '320-term-deleted-between-the-read-and-the-update-answers-an-empty-body-and-writes-no-audit-row',
]);

const h = seededHoursLater;
const termId = (n: number) => fixedId(3, n);
const entryId = (n: number) => fixedId(4, n);
const NO_TERM = fixedId(3, 999);
const NO_ENTRY = fixedId(4, 999);
const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const NO_COUNTRY = { scope: { kind: 'country', countryCodes: [] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const REGION_NOWHERE = { scope: { kind: 'region', regionIds: ['nowhere'] } };
const NO_SUBJECT = { sub: undefined };
const SUPPORT = { role: 'support' };
const VIEWER = { role: 'viewer' };
const CUSTOM_WITH = {
  role: 'custom-role-recorded',
  permissions: ['brands:manage'],
};
const CUSTOM_WITHOUT = {
  role: 'custom-role-recorded',
  permissions: ['other:manage'],
};

function term(n: number, row: Row): Row {
  return { _id: termId(n), createdAt: SEEDED_AT, updatedAt: SEEDED_AT, ...row };
}
function entry(n: number, row: Row): Row {
  return {
    _id: entryId(n),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}
const terms = (): Row[] => [
  term(1, {
    term: 'synthetic alpha',
    sort_order: 2,
    is_active: true,
    createdAt: h(1),
    updatedAt: h(1),
  }),
  term(4, { term: 'synthetic delta', sort_order: 5, is_active: true }),
  term(2, { term: 'synthetic beta', sort_order: 0, is_active: true }),
  term(5, { term: 'synthetic epsilon', sort_order: 3, is_active: true }),
  term(3, { term: 'synthetic gamma', sort_order: 1, is_active: false }),
  term(6, { term: 'synthetic zeta', is_active: true }),
];
const entries = (): Row[] => [
  entry(1, {
    term: 'synthetic casino',
    reason: 'Synthetic reason',
    createdAt: h(3),
    updatedAt: h(3),
  }),
  entry(2, { term: 'synthetic spam', createdAt: h(1), updatedAt: h(1) }),
  entry(4, {
    term: 'synthetic scam',
    reason: 'bulk import',
    createdAt: h(2),
    updatedAt: h(2),
  }),
  entry(3, { term: 'Synthetic Casino', createdAt: h(5), updatedAt: h(5) }),
];

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: `/admin/search/${route}`,
});
const send = (
  method: 'POST' | 'PUT' | 'DELETE',
  route: string,
  body?: unknown,
): RecordedRequest => ({
  method,
  path: `/admin/search/${route}`,
  ...(body === undefined ? {} : { body }),
});
const putTerm = (id: Types.ObjectId | string, body: Row): RecordedRequest =>
  send('PUT', `featured-terms/${id}`, body);
const delTerm = (id: Types.ObjectId | string): RecordedRequest =>
  send('DELETE', `featured-terms/${id}`);
const reorder = (body: unknown): RecordedRequest =>
  send('PUT', 'featured-terms/reorder', body);
const newTerm = (more: Row = {}): RecordedRequest =>
  send('POST', 'featured-terms', defined({ term: 'synthetic new', ...more }));
const newEntry = (more: Row = {}): RecordedRequest =>
  send('POST', 'blacklist', defined({ term: 'synthetic fresh', ...more }));
const delEntry = (id: Types.ObjectId | string): RecordedRequest =>
  send('DELETE', `blacklist/${id}`);
const importWords = (body: unknown): RecordedRequest =>
  send('POST', 'blacklist/import', body);
const order = (...ids: Array<Types.ObjectId | string>) => ({
  order: ids.map(String),
});
const words = (...keywords: unknown[]) => importWords({ keywords });

type World = { terms?: Row[]; entries?: Row[] };
type Opts = { world?: World; as?: Row; around?: Around; serverIds?: boolean };
type Step = StepOf<Opts>;

const GATED: Array<[string, () => RecordedRequest]> = [
  ['create-term', () => newTerm()],
  [
    'reorder-terms',
    () => reorder({ order: [String(termId(4)), String(termId(2))] }),
  ],
  ['update-term', () => putTerm(termId(1), { is_active: false })],
  ['delete-term', () => delTerm(termId(1))],
  ['create-entry', () => newEntry()],
  ['delete-entry', () => delEntry(entryId(1))],
  ['import-entries', () => importWords({ keywords: ['synthetic gate'] })],
];

const gateSteps = (): Step[] =>
  GATED.flatMap(([, req], index): Step[] => {
    const route = GATED[index][0];
    const first = 10 + index * 3;
    const serverIds = route === 'import-entries';
    return [
      [`${first}-viewer-is-refused-on-${route}`, req(), { as: VIEWER }],
      [
        `${first + 1}-support-role-is-let-in-on-${route}`,
        req(),
        { as: SUPPORT, serverIds },
      ],
      [
        `${first + 2}-custom-role-with-the-permission-is-let-in-on-${route}`,
        req(),
        { as: CUSTOM_WITH, serverIds },
      ],
    ];
  });

const customWithoutStep = (): Step[] =>
  numberedSteps(31, [
    [
      'custom-role-without-the-permission-is-refused-on-create-term',
      GATED[0][1](),
      { as: CUSTOM_WITHOUT },
    ],
  ]);

const listSteps = (): Step[] =>
  numberedSteps(35, [
    ['head-office-reads-the-terms-in-sort-order', get('featured-terms')],
    [
      'viewer-reads-the-terms',
      get('featured-terms'),
      { as: VIEWER, world: { terms: terms().slice(0, 2) } },
    ],
    [
      'no-terms-is-an-empty-list',
      get('featured-terms'),
      { world: { terms: [] } },
    ],
    [
      'country-team-reads-every-term-the-route-is-not-scoped',
      get('featured-terms'),
      { as: THAILAND },
    ],
    ['head-office-reads-the-entries-newest-first', get('blacklist')],
    [
      'viewer-reads-the-entries',
      get('blacklist'),
      { as: VIEWER, world: { entries: entries().slice(0, 2) } },
    ],
    [
      'no-entries-is-an-empty-list',
      get('blacklist'),
      { world: { entries: [] } },
    ],
    [
      'country-team-reads-every-entry-the-route-is-not-scoped',
      get('blacklist'),
      { as: THAILAND },
    ],
  ]);

const createTermSteps = (): Step[] =>
  numberedSteps(50, [
    ['term-alone-is-stored-with-sort-order-0-and-active', newTerm()],
    ['every-field-is-stored', newTerm({ sort_order: 7, is_active: false })],
    ['negative-sort-order-is-stored', newTerm({ sort_order: -3 })],
    ['fractional-sort-order-is-stored', newTerm({ sort_order: 1.5 })],
    [
      'term-is-stored-as-typed-with-its-spaces-and-case',
      newTerm({ term: '  Mixed Case  ' }),
    ],
    [
      'term-already-listed-is-added-again',
      newTerm({ term: 'synthetic alpha' }),
    ],
    ['empty-term-fails-the-schema-and-answers-500', newTerm({ term: '' })],
    ['missing-term-is-refused', newTerm({ term: undefined })],
    ['term-that-is-a-number-is-refused', newTerm({ term: 5 })],
    ['sort-order-that-is-text-is-refused', newTerm({ sort_order: '7' })],
    ['flag-that-is-text-is-refused', newTerm({ is_active: 'yes' })],
    ['extra-key-is-refused', newTerm({ colour: 'red' })],
    [
      'caller-with-no-subject-saves-the-term-and-writes-no-audit-row',
      newTerm(),
      { as: NO_SUBJECT },
    ],
    ['country-team-is-refused', newTerm(), { as: THAILAND }],
    ['country-with-no-market-is-refused', newTerm(), { as: NO_COUNTRY }],
    ['region-team-saves-the-term', newTerm(), { as: REGION }],
    ['region-with-no-market-is-refused', newTerm(), { as: REGION_NOWHERE }],
  ]);

const reorderSteps = (): Step[] =>
  numberedSteps(80, [
    [
      'listed-terms-take-their-positions-and-the-others-stay',
      reorder(order(termId(4), termId(2), termId(1))),
    ],
    [
      'empty-order-sends-no-write-and-still-writes-the-audit-row',
      reorder(order()),
    ],
    [
      'ids-that-match-no-term-change-nothing-and-are-still-reported',
      reorder(order(NO_TERM)),
    ],
    [
      'repeated-id-ends-at-its-last-position',
      reorder(order(termId(1), termId(2), termId(1))),
    ],
    [
      'id-that-is-not-an-id-is-refused-before-any-write',
      reorder(order(termId(1), 'not-an-id')),
    ],
    [
      'entry-that-is-not-text-is-refused-before-any-write',
      reorder({ order: [5] }),
    ],
    ['order-that-is-not-a-list-is-refused', reorder({ order: 'x' })],
    ['missing-order-is-refused', reorder({})],
    ['extra-key-is-refused', reorder({ order: [], more: 1 })],
    [
      'caller-with-no-subject-reorders-and-writes-no-audit-row',
      reorder(order(termId(4), termId(2))),
      { as: NO_SUBJECT },
    ],
    [
      'country-team-is-refused',
      reorder(order(termId(4), termId(2))),
      { as: THAILAND },
    ],
    [
      'region-team-reorders',
      reorder(order(termId(4), termId(2))),
      { as: REGION },
    ],
  ]);

const updateTermSteps = (): Step[] =>
  numberedSteps(110, [
    [
      'term-alone-changes-the-text',
      putTerm(termId(1), { term: 'synthetic renamed' }),
    ],
    ['sort-order-alone-moves-the-term', putTerm(termId(1), { sort_order: 9 })],
    [
      'flag-alone-switches-the-term-off',
      putTerm(termId(1), { is_active: false }),
    ],
    [
      'all-three-fields-change-together',
      putTerm(termId(1), {
        term: 'synthetic renamed',
        sort_order: 9,
        is_active: false,
      }),
    ],
    ['sort-order-zero-is-stored', putTerm(termId(1), { sort_order: 0 })],
    [
      'update-with-no-fields-changes-only-the-update-time-and-writes-no-audit-row',
      putTerm(termId(1), {}),
    ],
    [
      'same-values-change-only-the-update-time-and-write-no-audit-row',
      putTerm(termId(1), {
        term: 'synthetic alpha',
        sort_order: 2,
        is_active: true,
      }),
    ],
    [
      'unknown-term-answers-an-empty-body',
      putTerm(NO_TERM, { is_active: false }),
    ],
    [
      'term-id-that-is-not-an-id-is-refused',
      putTerm('not-an-id', { is_active: false }),
    ],
    ['term-that-is-a-number-is-refused', putTerm(termId(1), { term: 5 })],
    [
      'sort-order-that-is-text-is-refused',
      putTerm(termId(1), { sort_order: '9' }),
    ],
    ['flag-that-is-text-is-refused', putTerm(termId(1), { is_active: 'no' })],
    ['extra-key-is-refused', putTerm(termId(1), { colour: 'red' })],
    [
      'caller-with-no-subject-updates-the-term-and-writes-no-audit-row',
      putTerm(termId(1), { is_active: false }),
      { as: NO_SUBJECT },
    ],
    [
      'country-team-is-refused',
      putTerm(termId(1), { is_active: false }),
      { as: THAILAND },
    ],
    [
      'region-team-updates-the-term',
      putTerm(termId(1), { is_active: false }),
      { as: REGION },
    ],
  ]);

const deleteTermSteps = (): Step[] =>
  numberedSteps(140, [
    [
      'delete-removes-the-term-and-writes-an-audit-row-of-its-fields',
      delTerm(termId(1)),
    ],
    [
      'delete-of-a-term-that-is-gone-answers-success-and-writes-no-audit-row',
      delTerm(NO_TERM),
    ],
    ['term-id-that-is-not-an-id-is-refused', delTerm('not-an-id')],
    [
      'caller-with-no-subject-deletes-the-term-and-writes-no-audit-row',
      delTerm(termId(1)),
      { as: NO_SUBJECT },
    ],
    ['country-team-is-refused', delTerm(termId(1)), { as: THAILAND }],
    ['region-team-deletes-the-term', delTerm(termId(1)), { as: REGION }],
  ]);

const createEntrySteps = (): Step[] =>
  numberedSteps(160, [
    ['term-alone-is-stored-with-no-reason', newEntry()],
    ['term-and-reason-are-stored', newEntry({ reason: 'Synthetic reason' })],
    [
      'same-word-in-another-case-is-its-own-entry',
      newEntry({ term: 'SYNTHETIC CASINO' }),
    ],
    [
      'word-already-listed-fails-the-unique-index-and-answers-500',
      newEntry({ term: 'synthetic spam' }),
    ],
    ['empty-term-fails-the-schema-and-answers-500', newEntry({ term: '' })],
    ['missing-term-is-refused', newEntry({ term: undefined })],
    ['term-that-is-a-number-is-refused', newEntry({ term: 5 })],
    ['reason-that-is-a-number-is-refused', newEntry({ reason: 5 })],
    ['extra-key-is-refused', newEntry({ colour: 'red' })],
    [
      'caller-with-no-subject-saves-the-entry-and-writes-no-audit-row',
      newEntry(),
      { as: NO_SUBJECT },
    ],
    ['country-team-is-refused', newEntry(), { as: THAILAND }],
    ['region-team-saves-the-entry', newEntry(), { as: REGION }],
  ]);

const deleteEntrySteps = (): Step[] =>
  numberedSteps(190, [
    [
      'delete-removes-the-entry-and-writes-an-audit-row-of-its-fields',
      delEntry(entryId(1)),
    ],
    [
      'delete-of-an-entry-that-is-gone-answers-success-and-writes-no-audit-row',
      delEntry(NO_ENTRY),
    ],
    ['entry-id-that-is-not-an-id-is-refused', delEntry('not-an-id')],
    [
      'caller-with-no-subject-deletes-the-entry-and-writes-no-audit-row',
      delEntry(entryId(1)),
      { as: NO_SUBJECT },
    ],
    ['country-team-is-refused', delEntry(entryId(1)), { as: THAILAND }],
    ['region-team-deletes-the-entry', delEntry(entryId(1)), { as: REGION }],
  ]);

const importSteps = (): Step[] =>
  numberedSteps(210, [
    [
      'new-words-are-added-with-the-bulk-import-reason-and-counted',
      words('synthetic fresh one', 'synthetic fresh two'),
      { serverIds: true },
    ],
    [
      'listed-word-is-counted-as-existing-and-only-its-update-time-moves',
      words('synthetic spam'),
      { serverIds: true },
    ],
    [
      'new-and-listed-words-together',
      words('synthetic fresh one', 'synthetic spam', 'synthetic casino'),
      { serverIds: true },
    ],
    [
      'word-repeated-in-the-list-is-added-once',
      words('synthetic fresh one', 'synthetic fresh one'),
      { serverIds: true },
    ],
    [
      'empty-list-sends-no-write-and-answers-zero',
      words(),
      { serverIds: true },
    ],
    [
      'words-are-added-as-typed-with-no-trimming-or-case-change',
      words('  Mixed Case  '),
      { serverIds: true },
    ],
    ['empty-word-is-added-as-an-empty-term', words(''), { serverIds: true }],
    [
      'word-that-is-a-number-is-added-as-its-text',
      words(5),
      { serverIds: true },
    ],
    [
      'keywords-that-are-not-a-list-are-refused',
      importWords({ keywords: 'x' }),
    ],
    ['missing-keywords-are-refused', importWords({})],
    ['extra-key-is-refused', importWords({ keywords: [], colour: 'red' })],
    [
      'caller-with-no-subject-imports-and-writes-no-audit-row',
      words('synthetic fresh one'),
      { as: NO_SUBJECT, serverIds: true },
    ],
    ['country-team-is-refused', words('synthetic fresh one'), { as: THAILAND }],
    [
      'region-team-imports',
      words('synthetic fresh one'),
      { as: REGION, serverIds: true },
    ],
    [
      'region-with-no-market-is-refused',
      words('synthetic fresh one'),
      { as: REGION_NOWHERE },
    ],
  ]);

function plainStored(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) out[key] = value.toISOString();
    else if (
      value &&
      typeof value === 'object' &&
      typeof (value as { toHexString?: unknown }).toHexString === 'function'
    ) {
      out[key] = (value as { toHexString(): string }).toHexString();
    } else out[key] = value;
  }
  return out;
}

function timeOf(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' ? value : null;
}

describeBoth(
  'admin search terms and blacklist, recorded responses on PostgreSQL (#6417)',
  () => {
    jest.setTimeout(180_000);
    let server: TestPostgres;
    let pool: ReturnType<TestPostgres['newPool']>;
    let prisma: SpecPrismaClient;
    let schema: string;
    let adapter: PostgresSearchTermsAdapter | undefined;
    let side: Connection;
    let app: { close(): Promise<void> } | undefined;
    let mongoConnection: Connection | undefined;
    let httpServer: Parameters<typeof request>[0];
    const sideConnection = (): Connection => side;
    const connection = (): Connection => mongoConnection!;

    const port: SearchTermsPort = {
      listFeaturedTerms: () => adapter!.listFeaturedTerms(),
      addFeaturedTerm: (fields) => adapter!.addFeaturedTerm(fields),
      featuredTerm: (id) => adapter!.featuredTerm(id),
      updateFeaturedTerm: (id, fields) =>
        adapter!.updateFeaturedTerm(id, fields),
      deleteFeaturedTerm: (id) => adapter!.deleteFeaturedTerm(id),
      reorderFeaturedTerms: (ids) => adapter!.reorderFeaturedTerms(ids),
      listBlacklist: () => adapter!.listBlacklist(),
      addBlacklistEntry: (fields) => adapter!.addBlacklistEntry(fields),
      blacklistEntry: (id) => adapter!.blacklistEntry(id),
      deleteBlacklistEntry: (id) => adapter!.deleteBlacklistEntry(id),
      importBlacklist: (list, why) => adapter!.importBlacklist(list, why),
    };

    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const auditLog = () => connection().model(AdminActivityEvent.name);
    const rowsEffect = rowChanges(sideConnection, () => [
      collectionOf(FeaturedSearchTerm.name),
      collectionOf(SearchBlacklist.name),
      collectionOf(AdminActivityEvent.name),
    ]);
    const logsEffect = everyLogEffect();

    beforeAll(async () => {
      jest.useFakeTimers({
        now: STEP_BASE,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      server = await startTestPostgres();
      schema = await server.createSchema('recorded');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0010_search_terms.sql', schema);
      adapter = new PostgresSearchTermsAdapter(prisma, schema);
      const database = `recorded_admin_search_terms_${process.pid}_${Date.now()}`;
      const handles: BootHandles = {};
      const progress = bootProgress();
      const started = await withBootBudget(
        startRecordedApp(
          localMongoDatabaseUri(baseMongoUri!, database),
          adminSliceAppOptions({
            module: SearchRecordedModule,
            guards: [AuthAdminGuard],
            user: caller,
            newRowsIn: [],
            mongo: { monitorCommands: true },
            providers: [[SearchTermsPort as never, port]],
          }),
          handles,
          progress,
        ),
        RECORDED_BOOT_BUDGET_MS,
        progress,
      );
      app = started.app;
      mongoConnection = started.connection;
      httpServer = started.app.getHttpServer();
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(
            baseMongoUri!,
            started.connection.db!.databaseName,
          ),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      pinObjectIds();
    }, 120_000);

    afterAll(async () => {
      await side?.close();
      await mongoConnection?.dropDatabase().catch(() => undefined);
      await app?.close();
      await prisma?.$disconnect().catch(() => undefined);
      await server?.stop();
      jest.useRealTimers();
    });

    async function writeRows(
      table: string,
      kind: 'featured' | 'blacklist',
      rows: Row[],
    ) {
      await pool.query(`TRUNCATE "${schema}".${table}`);
      for (const row of rows) {
        const plain = plainStored(row);
        const created = timeOf(plain, 'createdAt');
        const updated = timeOf(plain, 'updatedAt');
        const doc = JSON.stringify(plain);
        if (kind === 'featured') {
          await pool.query(
            `INSERT INTO "${schema}".${table}
               (id, term, sort_order, created_at, updated_at, doc)
             VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6::json)`,
            [
              plain._id,
              typeof plain.term === 'string' ? plain.term : null,
              typeof plain.sort_order === 'number' ? plain.sort_order : null,
              created,
              updated,
              doc,
            ],
          );
        } else {
          await pool.query(
            `INSERT INTO "${schema}".${table}
               (id, term, created_at, updated_at, doc)
             VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5::json)`,
            [
              plain._id,
              typeof plain.term === 'string' ? plain.term : null,
              created,
              updated,
              doc,
            ],
          );
        }
      }
    }

    async function seed(world: World): Promise<void> {
      await writeRows(
        'featured_search_terms',
        'featured',
        world.terms ?? terms(),
      );
      await writeRows(
        'search_blacklists',
        'blacklist',
        world.entries ?? entries(),
      );
      await replaceRows(side, collectionOf(AdminActivityEvent.name), []);
      await side
        .collection(collectionOf(FeaturedSearchTerm.name))
        .deleteMany({});
      await side.collection(collectionOf(SearchBlacklist.name)).deleteMany({});
    }

    function comparableLogs(lines: unknown[]): unknown[] {
      return lines.filter((line) => !DRIVER_LOG.test(JSON.stringify(line)));
    }

    async function play(name: string, req: RecordedRequest): Promise<void> {
      await rowsEffect.begin();
      logsEffect.begin();
      const call = request(httpServer)[req.method.toLowerCase() as 'get'](
        req.path,
      );
      const res = await (req.body === undefined
        ? call
        : call.send(req.body as object));
      const json = /\bjson\b/.test(String(res.headers['content-type']));
      const recorded = JSON.parse(
        readFileSync(path.join(DIR, `${name}.json`), 'utf8'),
      ) as {
        response: { status: number; headers: Row; body: unknown };
        effects?: { rows?: Row; logs?: unknown[] };
      };
      const headers = Object.fromEntries(
        Object.keys(res.headers)
          .filter((header) => !TRANSPORT.has(header))
          .sort()
          .map((header) => [header, res.headers[header]]),
      );
      const body = json ? JSON.parse(res.text) : res.text;
      expect({ status: res.status, headers, body }).toEqual(recorded.response);
      expect(res.text).toBe(
        json ? JSON.stringify(recorded.response.body) : recorded.response.body,
      );
      const liveRows = (await rowsEffect.end()) as Row;
      const liveLogs = (await logsEffect.end()) as unknown[];
      const recordedRows = recorded.effects?.rows ?? {};
      expect(liveRows.admin_activity_events ?? null).toEqual(
        recordedRows.admin_activity_events ?? null,
      );
      expect(comparableLogs(JSON.parse(JSON.stringify(liveLogs)))).toEqual(
        comparableLogs(recorded.effects?.logs ?? []),
      );
    }

    async function runStep(
      name: string,
      req: RecordedRequest,
      opts: Opts = {},
    ) {
      await seed(opts.world ?? {});
      pinObjectIds();
      setStepClock(name, STEP_BASE);
      await asCaller(caller, opts.as ?? {}, async () => {
        const go = () => play(name, req);
        await (opts.around ? opts.around(go) : go());
      });
    }

    const fail = (
      target: () => object,
      method: string,
      calls: number[],
      kind: 'promise' | 'query',
    ): Around => failing(() => failStoreCalls(target(), method, calls, kind));

    const auditSteps = (): Step[] =>
      numberedSteps(300, [
        [
          'create-term-audit-write-fails-and-the-term-stays-saved',
          newTerm(),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'reorder-audit-write-fails-and-the-new-positions-stay',
          reorder(order(termId(4), termId(2))),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'update-term-audit-write-fails-and-the-update-stays',
          putTerm(termId(1), { is_active: false }),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'delete-term-audit-write-fails-and-the-term-stays-deleted',
          delTerm(termId(1)),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'create-entry-audit-write-fails-and-the-entry-stays-saved',
          newEntry(),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'delete-entry-audit-write-fails-and-the-entry-stays-deleted',
          delEntry(entryId(1)),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'import-audit-write-fails-and-the-new-words-stay',
          words('synthetic fresh one'),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
      ]).map((step, index): Step => {
        const numbers = [302, 304, 307, 310, 313, 316, 318];
        return [
          `${numbers[index]}-${step[0].replace(/^\d+-/, '')}`,
          step[1],
          step[2],
        ];
      });

    const replayed = (): Step[] => [
      ...gateSteps(),
      ...customWithoutStep(),
      ...listSteps(),
      ...createTermSteps(),
      ...reorderSteps(),
      ...updateTermSteps(),
      ...deleteTermSteps(),
      ...createEntrySteps(),
      ...deleteEntrySteps(),
      ...importSteps(),
      ...auditSteps(),
    ];

    it('replays every recording except the Mongoose spy and race steps', () => {
      const files = readdirSync(DIR)
        .filter((file) => file.endsWith('.json'))
        .map((file) => file.replace(/\.json$/, ''))
        .sort();
      const names = replayed().map(([name]) => name);
      const covered = new Set([...names, ...LEFT_OUT]);
      expect(files.filter((file) => !covered.has(file))).toEqual([]);
      expect(names.filter((name) => LEFT_OUT.has(name))).toEqual([]);
      expect(
        files.filter((file) => !names.includes(file) && !LEFT_OUT.has(file)),
      ).toEqual([]);
    });

    it.each(replayed())('%s', (name, req, opts) => runStep(name, req, opts));
  },
);
