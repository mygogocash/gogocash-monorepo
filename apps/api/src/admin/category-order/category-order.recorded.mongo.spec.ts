import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import { CategoryOrderController } from './category-order.controller';
import { CATEGORY_ORDER_PORT_PROVIDER } from './category-order.mongo.adapter';
import { CategoryOrderService } from './category-order.service';
import {
  RECORDING_ADMIN,
  SEEDED_AT,
  STEP_BASE,
  asCaller,
  assertUniqueNumbers,
  commandLog,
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
} from '../search/testing/search-recording-kit';

/**
 * #6402 Part 24: what `PUT /admin/category-order` answers and writes, recorded
 * on today's code before any call moves behind the data-access layer. The
 * controller and the service are listed in `AdminModule` and have no module of
 * their own, so a small module here wires exactly them, the service's port
 * (#6402 Part 26), the real `AdminScopeModule`, the audit service and the
 * Category and audit models.
 * The route saves the display order of the active categories: the body must
 * list every active category once, else 409 and nothing is written.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on `categories` and the audit log as the driver
 * sent them; every row change in those two collections (read through a second
 * connection that does not monitor commands); and every log line. Only
 * `AuthAdminGuard` is replaced, so the real `RolesGuard` runs and the role gate
 * is recorded. Everything is synthetic.
 *
 * Every step seeds the categories again, empties the audit log, pins the ids
 * the code mints and takes its clock from the number its name starts with, so a
 * step replays alone and in any order. A store failure fails ONE call of the step by name
 * (`failStoreCalls`): the answer rejects, as a store's does.
 */
@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: Category.name, schema: CategorySchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [CategoryOrderController],
  providers: [
    CategoryOrderService,
    CATEGORY_ORDER_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class CategoryOrderRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ROUTE = '/admin/category-order';
const categoryId = (n: number) => fixedId(5, n);
/** A category id no row carries. */
const NO_CATEGORY = fixedId(5, 999);

const put = (body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: ROUTE,
  body,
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

function category(n: number, row: Row): Row {
  return {
    _id: categoryId(n),
    name: `Synthetic Category ${n}`,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/**
 * The categories. Active ones carry `lifecycle_status: 'active'` (1, 3, 7, 8)
 * or none at all, as legacy rows do (2, 4). Categories 5 and 6 are retired and
 * purging: the read leaves them out. Positions: 2 holds 0, 1 and 7 both hold 1
 * (the id breaks the tie), 8 holds 3; 3 and 4 hold `null` and follow, in id
 * order. The rows are stored with the higher id of each tie first, so only the
 * comparator puts them in order. The read answers the rows with no status
 * before the active ones (it uses the status index, as the first mutant sweep
 * showed), so one `null` row arrives before the placed rows (4) and one after
 * them (3): a comparator that took a stored `null` for a position shows in
 * either.
 * Before the save the order is therefore 2, 1, 7, 8, 3, 4.
 */
const categories = (): Row[] => [
  category(7, {
    lifecycle_status: 'active',
    sort_order: 1,
    createdAt: h(2),
    updatedAt: h(2),
  }),
  category(4, { sort_order: null, createdAt: h(3), updatedAt: h(3) }),
  category(8, { lifecycle_status: 'active', sort_order: 3 }),
  category(3, { lifecycle_status: 'active', sort_order: null }),
  category(1, { lifecycle_status: 'active', sort_order: 1 }),
  category(2, { sort_order: 0 }),
  // Decoys: not active. Each would change the answer if the read took it.
  category(5, { lifecycle_status: 'retired', sort_order: 2 }),
  category(6, { lifecycle_status: 'purging' }),
];

const ids = (...numbers: number[]): string[] =>
  numbers.map((n) => String(categoryId(n)));

type World = { categories?: Row[] };
type Opts = { world?: World; as?: Row; around?: Around };
type Step = StepOf<Opts>;
const numbered = (start: number, list: Array<StepOf<Opts>>): Step[] =>
  numberedSteps(start, list);

const NEW_ORDER = ids(8, 3, 1, 2, 7, 4);
const save = (order: unknown = NEW_ORDER, more: Row = {}): RecordedRequest =>
  put({ order, ...more });

const gateSteps = (): Step[] =>
  numbered(10, [
    ['viewer-is-refused', save(), { as: VIEWER }],
    ['support-role-is-let-in', save(), { as: SUPPORT }],
    ['custom-role-with-the-permission-is-let-in', save(), { as: CUSTOM_WITH }],
    [
      'custom-role-without-the-permission-is-refused',
      save(),
      { as: CUSTOM_WITHOUT },
    ],
  ]);

const saveSteps = (): Step[] =>
  numbered(20, [
    [
      'every-active-category-gets-its-position-and-the-audit-row-lists-the-order-before-and-after',
      save(),
    ],
    [
      'the-same-order-as-before-is-saved-again-and-still-writes-the-audit-row',
      save(ids(2, 1, 7, 8, 3, 4)),
    ],
    [
      'a-single-active-category-is-saved',
      save(ids(1)),
      {
        world: {
          categories: [
            category(1, { lifecycle_status: 'active' }),
            category(5, { lifecycle_status: 'retired' }),
          ],
        },
      },
    ],
    [
      'order-that-lists-a-category-twice-is-refused',
      save(ids(1, 1, 2, 3, 4, 7)),
    ],
    ['order-that-leaves-a-category-out-is-refused', save(ids(1, 2))],
    [
      'order-with-an-unknown-category-is-refused',
      save([...ids(1, 2, 3, 4, 7), String(NO_CATEGORY)]),
    ],
    [
      'order-with-a-retired-category-in-place-of-an-active-one-is-refused',
      save(ids(1, 2, 3, 4, 7, 5)),
    ],
    [
      'order-entry-that-is-not-an-id-is-refused',
      save([...ids(1, 2, 3, 4, 7), 'not-an-id']),
    ],
    [
      'no-active-category-refuses-every-order',
      save(ids(5)),
      {
        world: {
          categories: [
            category(5, { lifecycle_status: 'retired' }),
            category(6, { lifecycle_status: 'purging' }),
          ],
        },
      },
    ],
    [
      'caller-with-no-subject-saves-the-order-and-writes-no-audit-row',
      save(),
      { as: NO_SUBJECT },
    ],
    ['country-team-is-refused-before-any-read', save(), { as: THAILAND }],
    [
      'country-with-no-market-is-refused-before-any-read',
      save(),
      { as: NO_COUNTRY },
    ],
    [
      'region-team-saves-the-order-and-the-audit-row-names-its-scope',
      save(),
      { as: REGION },
    ],
    [
      'region-with-no-market-is-refused-before-any-read',
      save(),
      { as: REGION_NOWHERE },
    ],
  ]);

const refusedSteps = (): Step[] =>
  numbered(40, [
    ['empty-order-is-refused', save([])],
    ['order-that-is-not-a-list-is-refused', save('x')],
    ['missing-order-is-refused', put({})],
    ['order-entry-that-is-not-text-is-refused', save([5])],
    ['extra-key-is-refused', save(NEW_ORDER, { more: 1 })],
  ]);

describeLocalMongo(
  'admin category order, recorded responses (#6402 Part 24)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    const sideConnection = (): Connection => side;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => [
      collectionOf(Category.name),
      collectionOf(AdminActivityEvent.name),
    ];
    const modelOf = (name: string) => () => connection().model(name);
    const categoryModel = modelOf(Category.name);
    const auditLog = modelOf(AdminActivityEvent.name);

    const { replay, connection } = useAdminSlice(
      'admin-category-order',
      baseMongoUri!,
      {
        module: CategoryOrderRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        // The audit rows are read by `rowChanges`, through the second
        // connection: the harness's own read of them would be a command here.
        newRowsIn: [],
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          rows: rowChanges(sideConnection, collections),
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
        collectionOf(Category.name),
        more.categories ?? categories(),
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
      numbered(100, [
        [
          'category-read-fails-and-nothing-is-written',
          save(),
          { around: fail(categoryModel, 'find', [1], 'query') },
        ],
        [
          'position-write-fails-and-no-audit-row-is-written',
          save(),
          { around: fail(categoryModel, 'bulkWrite', [1], 'promise') },
        ],
        [
          'audit-write-fails-and-the-new-positions-stay',
          save(),
          { around: fail(auditLog, 'create', [1], 'promise') },
        ],
      ]);

    assertUniqueNumbers(
      [
        ...gateSteps(),
        ...saveSteps(),
        ...refusedSteps(),
        ...failureSteps(),
      ].map(([name]) => name),
    );

    describe('role gate', () => steps(gateSteps()));
    describe('PUT category-order', () => {
      steps(saveSteps());
      steps(refusedSteps());
    });
    describe('store failures', () => steps(failureSteps()));
  },
);
