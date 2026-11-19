import mongoose, { type Connection, type Types } from 'mongoose';

import { AdminActivityEvent } from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import { SearchBlacklist } from './schemas/blacklist.schema';
import { FeaturedSearchTerm } from './schemas/featured-term.schema';
import {
  RECORDING_ADMIN,
  SEEDED_AT,
  STEP_BASE,
  asCaller,
  assertUniqueNumbers,
  atTheSeam,
  commandLog,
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
 * #6402 Part 24: what the featured search term routes and the search
 * blacklist routes of `admin/search` answer and write, recorded on today's code
 * before any call moves behind the data-access layer. Nine routes:
 * `GET`, `POST` and `PUT /admin/search/featured-terms`, `PUT .../reorder`,
 * `PUT` and `DELETE .../featured-terms/:id`, `GET` and `POST
 * /admin/search/blacklist`, `DELETE .../blacklist/:id` and `POST
 * .../blacklist/import`. None of them reads a shop. The rule routes and the
 * boost rule routes are recorded in `search-rules.recorded.mongo.spec.ts`.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on the two collections and the audit log as the
 * driver sent them; every row change in those three collections (read through
 * a second connection that does not monitor commands); and every log line.
 * Only `AuthAdminGuard` is replaced, so the real `RolesGuard` runs and the role
 * gate is recorded. Everything is synthetic.
 *
 * Every step seeds the two lists again, empties the audit log, pins the ids the
 * code mints and takes its clock from the number its name starts with, so a
 * step replays alone and in any order. A store failure fails ONE call of the step by name
 * (`failStoreCalls`): the answer rejects, as a store's does. The bulk import
 * inserts rows through an upsert, so the server mints their ids from its own
 * clock: those rows are shown without `_id`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const BASE = '/admin/search';
const termId = (n: number) => fixedId(3, n);
const entryId = (n: number) => fixedId(4, n);
/** A term id and an entry id no row carries. */
const NO_TERM = fixedId(3, 999);
const NO_ENTRY = fixedId(4, 999);

const get = (path: string): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}/${path}`,
});
const send = (
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): RecordedRequest => ({
  method,
  path: `${BASE}/${path}`,
  ...(body === undefined ? {} : { body }),
});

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

const h = seededHoursLater;

function term(n: number, row: Row): Row {
  return {
    _id: termId(n),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

function entry(n: number, row: Row): Row {
  return {
    _id: entryId(n),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/**
 * The featured terms, inserted in an order that is neither ascending nor
 * descending in `sort_order`. Term 3 is off and still listed; term 6 has no
 * sort order at all, which a sort puts first.
 */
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

/**
 * The blacklist, inserted in an order that is neither ascending nor descending
 * in creation time, so the sort (newest first) shows. Two words differ only in
 * case: the unique index is case sensitive.
 */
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

type World = { terms?: Row[]; entries?: Row[] };
type Opts = {
  world?: World;
  as?: Row;
  around?: Around;
  /** The step inserts through an upsert: its new rows show without `_id`. */
  serverIds?: boolean;
};
type Step = StepOf<Opts>;
const numbered = (start: number, list: Array<StepOf<Opts>>): Step[] =>
  numberedSteps(start, list);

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

/** Every route that changes something, for the role gate. */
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

/** Steps 10 to 30: three for each route that changes something. */
const gateSteps = (): Step[] =>
  GATED.flatMap(([route, request], index): Step[] => {
    const first = 10 + index * 3;
    const serverIds = route === 'import-entries';
    return [
      [`${first}-viewer-is-refused-on-${route}`, request(), { as: VIEWER }],
      [
        `${first + 1}-support-role-is-let-in-on-${route}`,
        request(),
        { as: SUPPORT, serverIds },
      ],
      [
        `${first + 2}-custom-role-with-the-permission-is-let-in-on-${route}`,
        request(),
        { as: CUSTOM_WITH, serverIds },
      ],
    ];
  });

const customWithoutStep = (): Step[] =>
  numbered(31, [
    [
      'custom-role-without-the-permission-is-refused-on-create-term',
      GATED[0][1](),
      { as: CUSTOM_WITHOUT },
    ],
  ]);

// ---------------------------------------------------------------------------
// The two lists
// ---------------------------------------------------------------------------
const listSteps = (): Step[] =>
  numbered(35, [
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

// ---------------------------------------------------------------------------
// POST /admin/search/featured-terms
// ---------------------------------------------------------------------------
const createTermSteps = (): Step[] =>
  numbered(50, [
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

// ---------------------------------------------------------------------------
// PUT /admin/search/featured-terms/reorder
// ---------------------------------------------------------------------------
const order = (...ids: Array<Types.ObjectId | string>) => ({
  order: ids.map(String),
});

const reorderSteps = (): Step[] =>
  numbered(80, [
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

// ---------------------------------------------------------------------------
// PUT / DELETE /admin/search/featured-terms/:id
// ---------------------------------------------------------------------------
const updateTermSteps = (): Step[] =>
  numbered(110, [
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
  numbered(140, [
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

// ---------------------------------------------------------------------------
// POST / DELETE /admin/search/blacklist
// ---------------------------------------------------------------------------
const createEntrySteps = (): Step[] =>
  numbered(160, [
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
  numbered(190, [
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

// ---------------------------------------------------------------------------
// POST /admin/search/blacklist/import
// ---------------------------------------------------------------------------
const words = (...keywords: unknown[]) => importWords({ keywords });

const importSteps = (): Step[] =>
  numbered(210, [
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

describeLocalMongo(
  'admin search terms and blacklist, recorded responses (#6402 Part 24)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    const sideConnection = (): Connection => side;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => [
      collectionOf(FeaturedSearchTerm.name),
      collectionOf(SearchBlacklist.name),
      collectionOf(AdminActivityEvent.name),
    ];
    const modelOf = (name: string) => () => connection().model(name);
    const featured = modelOf(FeaturedSearchTerm.name);
    const blacklist = modelOf(SearchBlacklist.name);
    const auditLog = modelOf(AdminActivityEvent.name);
    /** The collections whose new rows show without `_id` in this step. */
    let withoutIds = new Set<string>();

    const { replay, connection } = useAdminSlice(
      'admin-search-terms',
      baseMongoUri!,
      {
        module: SearchRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        // The audit rows are read by `rowChanges`, through the second
        // connection: the harness's own read of them would be a command here.
        newRowsIn: [],
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          rows: rowChanges(sideConnection, collections, () => withoutIds),
          logs: everyLogEffect(),
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      pinObjectIds();
    });

    afterAll(async () => {
      await side?.close();
    });

    /** The seeds, or the rows a step names instead. Run before every step. */
    async function seed(more: World, name: string): Promise<void> {
      await replaceRows(
        side,
        collectionOf(FeaturedSearchTerm.name),
        more.terms ?? terms(),
      );
      await replaceRows(
        side,
        collectionOf(SearchBlacklist.name),
        more.entries ?? entries(),
      );
      await replaceRows(side, collectionOf(AdminActivityEvent.name), []);
      pinObjectIds();
      setStepClock(name, STEP_BASE);
    }

    async function runStep(
      name: string,
      request: RecordedRequest,
      opts: Opts = {},
    ): Promise<void> {
      await seed(opts.world ?? {}, name);
      withoutIds = new Set(
        opts.serverIds ? [collectionOf(SearchBlacklist.name)] : [],
      );
      await asCaller(caller, opts.as ?? {}, async () => {
        const go = () => replay(name, request);
        await (opts.around ? opts.around(go) : go());
      });
    }

    const steps = (list: Step[]) =>
      list.forEach(([name, request, opts]) =>
        it(name, () => runStep(name, request, opts)),
      );

    /** A model's method fails for the listed calls of the step. */
    const fail = (
      target: () => object,
      method: string,
      calls: number[],
      kind: 'promise' | 'query',
    ): Around => failing(() => failStoreCalls(target(), method, calls, kind));

    /** Store failures: each fails ONE call of the step by name. */
    const failureSteps = (): Step[] =>
      numbered(300, [
        [
          'term-list-read-fails-and-answers-500',
          get('featured-terms'),
          { around: fail(featured, 'find', [1], 'query') },
        ],
        [
          'create-term-save-fails-and-nothing-is-written',
          newTerm(),
          { around: fail(featured, 'create', [1], 'promise') },
        ],
        [
          'create-term-audit-write-fails-and-the-term-stays-saved',
          newTerm(),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'reorder-write-fails-and-nothing-is-written',
          reorder(order(termId(4), termId(2))),
          { around: fail(featured, 'bulkWrite', [1], 'promise') },
        ],
        [
          'reorder-audit-write-fails-and-the-new-positions-stay',
          reorder(order(termId(4), termId(2))),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'update-term-first-read-fails-and-nothing-is-written',
          putTerm(termId(1), { is_active: false }),
          { around: fail(featured, 'findById', [1], 'query') },
        ],
        [
          'update-term-write-fails-and-no-audit-row-is-written',
          putTerm(termId(1), { is_active: false }),
          { around: fail(featured, 'findByIdAndUpdate', [1], 'query') },
        ],
        [
          'update-term-audit-write-fails-and-the-update-stays',
          putTerm(termId(1), { is_active: false }),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'delete-term-first-read-fails-and-nothing-is-deleted',
          delTerm(termId(1)),
          { around: fail(featured, 'findById', [1], 'query') },
        ],
        [
          'delete-term-delete-fails-and-no-audit-row-is-written',
          delTerm(termId(1)),
          { around: fail(featured, 'findByIdAndDelete', [1], 'query') },
        ],
        [
          'delete-term-audit-write-fails-and-the-term-stays-deleted',
          delTerm(termId(1)),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'entry-list-read-fails-and-answers-500',
          get('blacklist'),
          { around: fail(blacklist, 'find', [1], 'query') },
        ],
        [
          'create-entry-save-fails-and-nothing-is-written',
          newEntry(),
          { around: fail(blacklist, 'create', [1], 'promise') },
        ],
        [
          'create-entry-audit-write-fails-and-the-entry-stays-saved',
          newEntry(),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'delete-entry-first-read-fails-and-nothing-is-deleted',
          delEntry(entryId(1)),
          { around: fail(blacklist, 'findById', [1], 'query') },
        ],
        [
          'delete-entry-delete-fails-and-no-audit-row-is-written',
          delEntry(entryId(1)),
          { around: fail(blacklist, 'findByIdAndDelete', [1], 'query') },
        ],
        [
          'delete-entry-audit-write-fails-and-the-entry-stays-deleted',
          delEntry(entryId(1)),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
        [
          'import-write-fails-and-nothing-is-written',
          words('synthetic fresh one'),
          {
            serverIds: true,
            around: fail(blacklist, 'bulkWrite', [1], 'promise'),
          },
        ],
        [
          'import-audit-write-fails-and-the-new-words-stay',
          words('synthetic fresh one'),
          {
            serverIds: true,
            around: fail(auditLog, 'create', [1], 'promise'),
          },
        ],
      ]);

    /** A competitor writes between a read and the write that follows it. */
    const raceSteps = (): Step[] =>
      numbered(320, [
        [
          'term-deleted-between-the-read-and-the-update-answers-an-empty-body-and-writes-no-audit-row',
          putTerm(termId(1), { is_active: false }),
          {
            around: (go) =>
              atTheSeam(
                featured(),
                'findByIdAndUpdate',
                () =>
                  side
                    .collection(collectionOf(FeaturedSearchTerm.name))
                    .deleteOne({ _id: termId(1) }),
                go,
              ),
          },
        ],
      ]);

    assertUniqueNumbers(
      [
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
        ...failureSteps(),
        ...raceSteps(),
      ].map(([name]) => name),
    );

    describe('role gate', () => {
      steps(gateSteps());
      steps(customWithoutStep());
    });
    describe('GET featured-terms and blacklist', () => steps(listSteps()));
    describe('POST featured-terms', () => steps(createTermSteps()));
    describe('PUT featured-terms/reorder', () => steps(reorderSteps()));
    describe('PUT featured-terms/:id', () => steps(updateTermSteps()));
    describe('DELETE featured-terms/:id', () => steps(deleteTermSteps()));
    describe('POST blacklist', () => steps(createEntrySteps()));
    describe('DELETE blacklist/:id', () => steps(deleteEntrySteps()));
    describe('POST blacklist/import', () => steps(importSteps()));
    describe('store failures', () => steps(failureSteps()));
    describe('races', () => steps(raceSteps()));
  },
);
