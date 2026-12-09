import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Types } from 'mongoose';

import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import {
  checkEveryStepReplayed,
  hexOf,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from '../admin-f7-pg.kit';
import {
  RECORDING_ADMIN,
  SEEDED_AT,
  STEP_BASE,
  asCaller,
  assertUniqueNumbers,
  fixedId,
  numberedSteps,
  pinObjectIds,
  seededHoursLater,
  setStepClock,
  type Around,
  type Row,
  type StepOf,
} from '../search/testing/search-recording-kit';
import { CategoryOrderController } from './category-order.controller';
import { CategoryOrderPort } from './category-order.port';
import { PostgresCategoryOrderAdapter } from './category-order.postgres.adapter';
import { CategoryOrderService } from './category-order.service';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const RECORDED_DIR = path.join(
  __dirname,
  '../../test-support/recorded/admin-category-order',
);

const ROUTE = '/admin/category-order';
const categoryId = (n: number) => fixedId(5, n);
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

describePg(
  'admin category order on PostgreSQL 19 (#6402 Part 24 / #6424)',
  () => {
    jest.setTimeout(90_000);
    let ctx: AdminF7PgContext;
    let app: INestApplication;
    const replayed = new Set<string>();
    let failActiveRead = false;
    let failSavePositions = false;
    let failAuditWrite = false;

    beforeAll(async () => {
      ctx = await startAdminF7Pg('admin_cat_order_pg');
      jest.useFakeTimers({
        now: SEEDED_AT,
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

      const baseOrderPort = new PostgresCategoryOrderAdapter(
        ctx.pool,
        ctx.schema,
      );
      const orderPort: CategoryOrderPort = {
        activeCategories: async () => {
          if (failActiveRead) throw new Error('mongo down');
          return baseOrderPort.activeCategories();
        },
        setPositions: async (orderedIds) => {
          if (failSavePositions) throw new Error('mongo down');
          return baseOrderPort.setPositions(orderedIds);
        },
      };

      const baseActivityPort = new PostgresAdminActivityAdapter(
        ctx.pool,
        ctx.schema,
      );
      const activityPort: AdminActivityPort = new Proxy(baseActivityPort, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && prop.startsWith('insert')) {
            return async (input: unknown) => {
              if (failAuditWrite) throw new Error('mongo down');
              return (
                target[prop as 'insertChange'] as (
                  i: unknown,
                ) => Promise<unknown>
              )(input);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      const testing = await Test.createTestingModule({
        controllers: [CategoryOrderController],
        providers: [
          CategoryOrderService,
          { provide: CategoryOrderPort, useValue: orderPort },
          AdminActivityService,
          { provide: AdminActivityPort, useValue: activityPort },
          AdminScopeService,
          {
            provide: AdminScopePort,
            useValue: new PostgresAdminScopeAdapter(ctx.pool, ctx.schema),
          },
          RolesGuard,
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue({
          canActivate: (execCtx: {
            switchToHttp: () => { getRequest: () => { user?: unknown } };
          }) => {
            execCtx.switchToHttp().getRequest().user = caller;
            return true;
          },
        })
        .compile();

      app = testing.createNestApplication({ logger: false });
      installAdminF7AppGlobals(app);
      await app.init();
      pinObjectIds();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await app?.close();
      await ctx?.close();
      checkEveryStepReplayed(replayed, RECORDED_DIR);
    });

    async function seed(more: World, name: string): Promise<void> {
      failActiveRead = false;
      failSavePositions = false;
      failAuditWrite = false;
      await truncateAdminF7Tables(ctx, ['admin_activity_events', 'categories']);
      const tbl = pgTable('categories', ctx.schema);
      for (const row of more.categories ?? categories()) {
        const hasStatus = 'lifecycle_status' in row;
        const statusVal = row.lifecycle_status as string | null | undefined;
        const statusKind = !hasStatus
          ? null
          : statusVal === null
            ? 'null'
            : 'enum';
        const hasSort = 'sort_order' in row;
        const sortVal = row.sort_order as number | null | undefined;
        const sortKind = !hasSort ? null : sortVal === null ? 'null' : 'number';
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (
            id, name, lifecycle_status, lifecycle_status_kind,
            sort_order, sort_order_kind, created_at, updated_at
          ) VALUES (
            ${hexOf(row._id as Types.ObjectId | string)},
            ${row.name as string},
            ${statusVal ?? null},
            ${statusKind},
            ${sortVal ?? null},
            ${sortKind},
            ${row.createdAt as Date},
            ${row.updatedAt as Date}
          )`,
        );
      }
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
        const go = () =>
          replayAdminF7Http(app, RECORDED_DIR, name, request, replayed);
        await (opts.around ? opts.around(go) : go());
      });
    }

    const steps = (list: Step[]) =>
      list.forEach(([name, request, opts]) =>
        it(name, () => runStep(name, request, opts)),
      );

    const failureSteps = (): Step[] =>
      numbered(100, [
        [
          'category-read-fails-and-nothing-is-written',
          save(),
          {
            around: async (run) => {
              failActiveRead = true;
              await run();
            },
          },
        ],
        [
          'position-write-fails-and-no-audit-row-is-written',
          save(),
          {
            around: async (run) => {
              failSavePositions = true;
              await run();
            },
          },
        ],
        [
          'audit-write-fails-and-the-new-positions-stay',
          save(),
          {
            around: async (run) => {
              failAuditWrite = true;
              await run();
            },
          },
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
