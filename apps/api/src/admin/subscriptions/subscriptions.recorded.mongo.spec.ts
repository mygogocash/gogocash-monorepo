import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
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
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';

import {
  RECORDING_ADMIN,
  RecordedAnswerInterceptor,
  answerWhenRun,
  asCaller,
  beforeRun,
  commandLog,
  failCalls,
  failWhenRun,
  failing,
  fixedId,
  pinObjectIds,
  refusingWrites,
  replaceRows,
  rowChanges,
  setStepClock,
  type Around,
  type Row,
} from '../membership/testing/recording-kit';
import {
  SubscriptionPlan,
  SubscriptionPlanSchema,
} from './schemas/subscription-plan.schema';
import {
  Subscription,
  SubscriptionSchema,
} from './schemas/subscription.schema';
import { SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';
import { SUBSCRIPTION_PLANS_PORT_PROVIDER } from './subscription-plans.mongo.adapter';
import { SUBSCRIPTIONS_PORT_PROVIDER } from './subscriptions.mongo.adapter';

/**
 * #6402 Part 20: what the eight `admin/subscription` routes answer, recorded
 * on today's code before any call moves behind the data-access layer:
 * `GET stats`, `GET plans`, `POST plans`, `PUT plans/:id`, `DELETE plans/:id`,
 * `GET subscriptions`, `GET subscriptions/:id` and `PUT
 * subscriptions/:id/:action`. The controller and the service are listed in
 * `AdminModule` and have no module of their own, so a small module here wires
 * exactly them, the real `AdminScopeModule`, the real `UserDataModule` (the
 * scope reads members through `UserReadPort`) and the User, SubscriptionPlan,
 * Subscription and `AdminActivityEvent` models. Only `AuthAdminGuard` is
 * replaced, so the real `RolesGuard` runs and the role gate is recorded.
 *
 * KEPT, per step: the request; the status, headers and body (byte for byte);
 * the driver commands on the plan, subscription, member and audit collections
 * as the driver sent them, each with its transaction, its `maxTimeMS` and
 * every commit and abort; every row change in those collections (read through
 * a second connection that does not monitor commands); the new rows in
 * `admin_activity_events`; and every log line.
 *
 * `Subscription.user_id` and `plan_id` are Mixed paths: a row may hold an id as
 * an ObjectId or as its 24-hex text, and a stray row holds neither. The seeds
 * hold all three forms, so a read that matches one form shows in the answer.
 *
 * Seeds: every collection a step may change is emptied and filled again before
 * the step; ids are fixed (`20...`); the clock is 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's own number in minutes. Everything is synthetic.
 * `extend` adds calendar days in the SERVER's zone (`setDate`): every
 * period end the steps extend lies after the only daylight-saving change of
 * the three replay zones (America/Los_Angeles, 1 Nov 2026), so the answer is
 * the same instant in each.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

@Module({
  imports: [
    AdminScopeModule,
    UserDataModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: SubscriptionPlan.name, schema: SubscriptionPlanSchema },
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [SubscriptionsController],
  providers: [
    SubscriptionsService,
    SUBSCRIPTION_PLANS_PORT_PROVIDER,
    SUBSCRIPTIONS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: APP_INTERCEPTOR, useClass: RecordedAnswerInterceptor },
  ],
})
class SubscriptionsRecordedModule {}

const ROUTE = '/admin/subscription';
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const at = (iso: string) => new Date(iso);

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const put = (path: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path,
  body,
});
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const del = (path: string): RecordedRequest => ({ method: 'DELETE', path });

// ---------------------------------------------------------------------------
// The synthetic world
// ---------------------------------------------------------------------------

const memberId = (n: number) => fixedId(1, n);
const planId = (n: number) => fixedId(5, n);
const subId = (n: number) => fixedId(6, n);
const hex = (id: { toHexString(): string }) => id.toHexString();

const WORDS = [
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
];

function member(n: number, market: string | undefined, row: Row = {}): Row {
  return {
    _id: memberId(n),
    id_firebase: `synthetic-firebase-${n}`,
    email: `member.${n}@example.invalid`,
    username: `synthetic_${WORDS[n] ?? n}`,
    ...(market === undefined ? {} : { market }),
    credit_score: 100 + n,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...row,
  };
}

function plan(n: number, name: string, row: Row = {}): Row {
  return {
    _id: planId(n),
    name,
    description: `Synthetic description ${n}`,
    price: 0,
    currency: 'THB',
    billing_cycle: 'monthly',
    features: [`Synthetic feature ${n}`],
    trial_days: n,
    is_active: true,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...row,
  };
}

/** A subscription; an id given as text is stored as its 24-hex text. */
function subscription(
  n: number,
  user: number | string,
  planRef: number | string,
  row: Row = {},
): Row {
  return {
    _id: subId(n),
    user_id: typeof user === 'number' ? memberId(user) : user,
    plan_id: typeof planRef === 'number' ? planId(planRef) : planRef,
    status: 'active',
    current_period_start: at('2026-11-01T05:00:00.000Z'),
    current_period_end: at('2026-12-01T05:00:00.000Z'),
    paused_at: null,
    cancelled_at: null,
    createdAt: at('2026-11-01T05:00:00.000Z'),
    updatedAt: at('2026-11-01T05:00:00.000Z'),
    ...row,
  };
}

type World = { users: Row[]; plans: Row[]; subscriptions: Row[] };

/**
 * A row whose member value is no id. It is NOT in the base world: a read that
 * populates the member meets it and answers 500 (the populate cannot cast it),
 * so the steps that need it say so in their names and add it themselves.
 */
const stray = subscription(7, 'not-an-id', 1, {
  createdAt: at('2026-11-04T05:00:00.000Z'),
});

/**
 * Members 1 and 2 are Thai, 3 has no market (read as Thai), 4 is in Singapore,
 * 5 in Vietnam, 6 and 7 are Thai. Plans are priced so that insertion order,
 * price order and name order all differ. Subscription 2 holds its member as
 * text, 9 holds its PLAN as text, and 10 belongs to a member whose row is
 * gone.
 */
function baseWorld(): World {
  return {
    users: [
      member(1, 'TH'),
      member(2, 'TH'),
      member(3, undefined),
      member(4, 'SG'),
      member(5, 'VN'),
      member(6, 'TH'),
      member(7, 'TH'),
    ],
    plans: [
      plan(1, 'Synthetic Plan Monthly', { price: 49 }),
      plan(2, 'Synthetic Plan Quarterly', {
        price: 129,
        billing_cycle: 'quarterly',
      }),
      plan(3, 'Synthetic Plan Yearly', { price: 490, billing_cycle: 'yearly' }),
      plan(4, 'Synthetic Plan Unused', { price: 5, is_active: false }),
    ],
    subscriptions: [
      subscription(1, 1, 1, { createdAt: at('2026-11-10T05:00:00.000Z') }),
      subscription(2, hex(memberId(2)), 1, {
        createdAt: at('2026-11-09T05:00:00.000Z'),
      }),
      subscription(3, 3, 2, {
        status: 'paused',
        paused_at: at('2026-11-12T05:00:00.000Z'),
        createdAt: at('2026-11-08T05:00:00.000Z'),
      }),
      subscription(4, 4, 3, { createdAt: at('2026-11-07T05:00:00.000Z') }),
      subscription(5, 5, 2, {
        status: 'cancelled',
        cancelled_at: at('2026-11-05T05:00:00.000Z'),
        createdAt: at('2026-11-06T05:00:00.000Z'),
      }),
      subscription(6, 6, 1, {
        status: 'expired',
        createdAt: at('2026-11-05T05:00:00.000Z'),
      }),
      subscription(8, 1, 3, { createdAt: at('2026-11-03T05:00:00.000Z') }),
      subscription(9, 7, hex(planId(2)), {
        createdAt: at('2026-11-02T05:00:00.000Z'),
      }),
      subscription(10, 70, 1, { createdAt: at('2026-10-30T05:00:00.000Z') }),
    ],
  };
}

const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const SINGAPORE = { scope: { kind: 'country', countryCodes: ['SG'] } };
const VIETNAM = { scope: { kind: 'country', countryCodes: ['VN'] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const NO_REGION = { scope: { kind: 'region', regionIds: ['nowhere'] } };
const NO_COUNTRY = { scope: { kind: 'country', countryCodes: [] } };

describeLocalMongo(
  'admin subscriptions, recorded responses (#6402 Part 20)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    const sideConnection = (): Connection => side;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => [
      collectionOf(SubscriptionPlan.name),
      collectionOf(Subscription.name),
      collectionOf(User.name),
      collectionOf(AdminActivityEvent.name),
    ];
    const recordedCollections = () =>
      collections().filter((name) => name !== 'admin_activity_events');

    const { replay, connection } = useAdminSlice(
      'admin-subscriptions',
      baseMongoUri!,
      {
        module: SubscriptionsRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections, {
            // The harness reads the whole audit collection to know the rows a
            // step added. These routes only ever insert there.
            skip: (row) =>
              row.collection === 'admin_activity_events' &&
              (row.op === 'getMore' ||
                (row.op === 'find' &&
                  JSON.stringify(row.filter) === '{}' &&
                  JSON.stringify(row.sort) === '[["$natural",1]]')),
          }),
          rows: rowChanges(sideConnection, recordedCollections),
          logs: everyLogEffect(),
        },
      },
    );

    const planModel = () => connection().model(SubscriptionPlan.name);
    const subscriptionModel = () => connection().model(Subscription.name);
    const userModel = () => connection().model(User.name);

    async function world(
      edit: ((w: World) => World) | undefined,
      name: string,
    ): Promise<void> {
      const w = edit ? edit(baseWorld()) : baseWorld();
      await replaceRows(side, collectionOf(User.name), w.users);
      await replaceRows(side, collectionOf(SubscriptionPlan.name), w.plans);
      await replaceRows(side, collectionOf(Subscription.name), w.subscriptions);
      await replaceRows(side, collectionOf(AdminActivityEvent.name), []);
      pinObjectIds();
      setStepClock(name, STEP_BASE);
    }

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
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
      pinObjectIds();
    });

    afterAll(async () => {
      await side?.close();
    });

    type StepOptions = {
      edit?: (w: World) => World;
      as?: Row;
      around?: Around;
    };

    async function runStep(
      name: string,
      req: RecordedRequest,
      opts: StepOptions = {},
    ): Promise<void> {
      await world(opts.edit, name);
      await asCaller(caller, opts.as ?? {}, async () => {
        const go = () => replay(name, req);
        await (opts.around ? opts.around(go) : go());
      });
    }

    const step = (name: string, req: RecordedRequest, opts: StepOptions = {}) =>
      it(name, () => runStep(name, req, opts));

    const only = (rows: Partial<World>) => (w: World) => ({ ...w, ...rows });
    const addRows = (rows: Partial<World>) => (w: World) => ({
      users: [...w.users, ...(rows.users ?? [])],
      plans: [...w.plans, ...(rows.plans ?? [])],
      subscriptions: [...w.subscriptions, ...(rows.subscriptions ?? [])],
    });
    const withStray = addRows({ subscriptions: [stray] });
    const planAt = (n: number) => hex(planId(n));
    const subAt = (n: number) => hex(subId(n));

    // -----------------------------------------------------------------------
    // Gates
    // -----------------------------------------------------------------------

    describe('gates', () => {
      step(
        '001-support-reading-the-plan-list-is-refused',
        get(`${ROUTE}/plans`),
        { as: { role: 'support' } },
      );
      step(
        '002-approver-saving-a-plan-is-refused-before-its-body-is-read',
        post(`${ROUTE}/plans`, { name: 123 }),
        { as: { role: 'approver' } },
      );
      step(
        '003-viewer-reading-the-subscription-list-is-refused',
        get(`${ROUTE}/subscriptions`),
        { as: { role: 'viewer' } },
      );
      step(
        '004-creating-a-plan-with-no-admin-identity-is-refused-before-any-write',
        post(`${ROUTE}/plans`, {
          name: 'Synthetic Plan Created',
          description: 'Synthetic',
          price: 1,
          billing_cycle: 'monthly',
        }),
        { as: { sub: undefined } },
      );
      step(
        '005-saving-a-plan-with-no-admin-identity-is-refused-before-any-write',
        put(`${ROUTE}/plans/${planAt(1)}`, { price: 1 }),
        { as: { sub: undefined } },
      );
      step(
        '006-deleting-a-plan-with-no-admin-identity-is-refused-before-any-write',
        del(`${ROUTE}/plans/${planAt(4)}`),
        { as: { sub: undefined } },
      );
      step(
        '007-reading-one-subscription-with-no-admin-identity-is-refused',
        get(`${ROUTE}/subscriptions/${subAt(1)}`),
        { as: { sub: undefined } },
      );
      step(
        '008-acting-on-a-subscription-with-no-admin-identity-is-refused',
        put(`${ROUTE}/subscriptions/${subAt(1)}/pause`, {}),
        { as: { sub: undefined } },
      );
    });

    // -----------------------------------------------------------------------
    // GET stats
    // -----------------------------------------------------------------------

    describe('stats', () => {
      const stats = get(`${ROUTE}/stats`);
      step(
        '101-stats-head-office-counts-every-status-and-sums-the-active-plan-prices',
        stats,
      );
      step(
        '102-stats-thailand-team-counts-its-members-in-both-id-forms',
        stats,
        { as: THAILAND },
      );
      step('103-stats-singapore-team-counts-only-its-member', stats, {
        as: SINGAPORE,
      });
      step(
        '104-stats-vietnam-team-has-no-active-subscription-so-no-revenue',
        stats,
        { as: VIETNAM },
      );
      step('105-stats-region-counts-the-members-of-its-countries', stats, {
        as: REGION,
      });
      step(
        '106-stats-region-with-no-country-counts-nothing-and-reads-nothing',
        stats,
        { as: NO_REGION },
      );
      step(
        '107-stats-country-team-with-no-country-counts-nothing-and-reads-nothing',
        stats,
        { as: NO_COUNTRY },
      );
      step('108-stats-with-no-subscription-answers-zero-revenue', stats, {
        edit: only({ subscriptions: [] }),
      });
      step(
        '109-stats-a-subscription-whose-plan-is-gone-adds-no-revenue',
        stats,
        { edit: only({ plans: [] }) },
      );
      step('110-stats-status-count-read-fails-answers-500', stats, {
        around: failing(() =>
          failWhenRun(subscriptionModel(), 'aggregate', [1]),
        ),
      });
      step('111-stats-revenue-read-fails-answers-500', stats, {
        around: failing(() =>
          failWhenRun(subscriptionModel(), 'aggregate', [2]),
        ),
      });
      step(
        '112-stats-the-read-of-the-members-holding-subscriptions-fails-answers-500',
        stats,
        {
          as: THAILAND,
          around: failing(() =>
            failWhenRun(subscriptionModel(), 'aggregate', [1]),
          ),
        },
      );
      step('113-stats-the-member-scope-read-fails-answers-500', stats, {
        as: THAILAND,
        around: failing(() => failWhenRun(userModel(), 'find', [1])),
      });
      step('114-stats-head-office-counts-a-stray-row-too', stats, {
        edit: withStray,
      });
      step('115-stats-thailand-team-leaves-out-a-stray-row', stats, {
        as: THAILAND,
        edit: withStray,
      });
    });

    // -----------------------------------------------------------------------
    // GET plans
    // -----------------------------------------------------------------------

    describe('plan list', () => {
      const plans = get(`${ROUTE}/plans`);
      step(
        '201-plans-lists-every-plan-cheapest-first-with-its-active-subscribers',
        plans,
      );
      step('202-plans-thailand-team-counts-its-members-subscribers', plans, {
        as: THAILAND,
      });
      step('203-plans-singapore-team-counts-only-its-member', plans, {
        as: SINGAPORE,
      });
      step(
        '204-plans-region-with-no-country-lists-every-plan-at-zero-and-reads-no-member',
        plans,
        { as: NO_REGION },
      );
      step(
        '205-plans-country-team-with-no-country-lists-every-plan-at-zero',
        plans,
        { as: NO_COUNTRY },
      );
      step('206-plans-with-no-plan-answers-an-empty-list', plans, {
        edit: only({ plans: [] }),
      });
      step(
        '207-plans-add-up-a-plan-stored-once-as-an-id-and-once-as-text',
        plans,
        {
          edit: addRows({
            subscriptions: [
              subscription(11, 6, hex(planId(1)), {
                createdAt: at('2026-11-01T06:00:00.000Z'),
              }),
            ],
          }),
        },
      );
      step('208-plans-read-fails-answers-500', plans, {
        around: failing(() => failWhenRun(planModel(), 'find', [1])),
      });
      step('209-plans-subscriber-count-read-fails-answers-500', plans, {
        around: failing(() =>
          failWhenRun(subscriptionModel(), 'aggregate', [1]),
        ),
      });
      step(
        '210-plans-the-read-of-the-members-holding-subscriptions-fails-answers-500',
        plans,
        {
          as: THAILAND,
          around: failing(() =>
            failWhenRun(subscriptionModel(), 'aggregate', [1]),
          ),
        },
      );
      step('211-plans-the-member-scope-read-fails-answers-500', plans, {
        as: THAILAND,
        around: failing(() => failWhenRun(userModel(), 'find', [1])),
      });
      step('212-plans-head-office-counts-a-stray-row-too', plans, {
        edit: withStray,
      });
      step('213-plans-thailand-team-leaves-out-a-stray-row', plans, {
        as: THAILAND,
        edit: withStray,
      });
    });

    // -----------------------------------------------------------------------
    // POST plans
    // -----------------------------------------------------------------------

    describe('create plan', () => {
      const created = 'Synthetic Plan Created';
      const body = (more: Row = {}) => ({
        name: created,
        description: 'Synthetic description',
        price: 59,
        billing_cycle: 'monthly',
        ...more,
      });
      const create = (b: unknown) => post(`${ROUTE}/plans`, b);
      const plans = () => collectionOf(SubscriptionPlan.name);
      const audit = () => collectionOf(AdminActivityEvent.name);

      step(
        '301-create-a-plan-with-every-field',
        create(
          body({
            currency: 'USD',
            features: ['Synthetic perk A', 'Synthetic perk B'],
            trial_days: 14,
            is_active: false,
            billing_cycle: 'yearly',
          }),
        ),
      );
      step(
        '302-create-a-plan-with-only-the-required-fields-takes-every-default',
        create(body()),
      );
      step(
        '303-create-a-plan-with-is-active-text-true-reads-as-true',
        create(body({ is_active: 'true' })),
      );
      step(
        '304-create-a-plan-with-is-active-text-false-reads-as-false',
        create(body({ is_active: 'false' })),
      );
      step(
        '305-create-a-plan-with-a-quarterly-cycle',
        create(body({ billing_cycle: 'quarterly' })),
      );
      step(
        '306-create-a-plan-with-a-price-of-zero',
        create(body({ price: 0 })),
      );
      step(
        '307-create-a-plan-with-no-name-is-refused',
        create({
          description: 'Synthetic',
          price: 1,
          billing_cycle: 'monthly',
        }),
      );
      step(
        '308-create-a-plan-with-no-description-is-refused',
        create({ name: created, price: 1, billing_cycle: 'monthly' }),
      );
      step(
        '309-create-a-plan-with-no-price-is-refused',
        create({
          name: created,
          description: 'Synthetic',
          billing_cycle: 'monthly',
        }),
      );
      step(
        '310-create-a-plan-with-a-negative-price-is-refused',
        create(body({ price: -1 })),
      );
      step(
        '311-create-a-plan-with-a-cycle-outside-the-list-is-refused',
        create(body({ billing_cycle: 'weekly' })),
      );
      step(
        '312-create-a-plan-with-negative-trial-days-is-refused',
        create(body({ trial_days: -1 })),
      );
      step(
        '313-create-a-plan-with-features-that-are-not-a-list-is-refused',
        create(body({ features: 'perk' })),
      );
      step(
        '314-create-a-plan-with-an-unknown-field-is-refused',
        create(body({ colour: 'red' })),
      );
      step('315-create-a-plan-thailand-team-is-allowed', create(body()), {
        as: THAILAND,
      });
      step(
        '316-create-a-plan-singapore-team-is-refused-the-thai-list',
        create(body()),
        { as: SINGAPORE },
      );
      step(
        '317-create-a-plan-region-with-thailand-is-allowed',
        create(body()),
        {
          as: REGION,
        },
      );
      step(
        '318-create-a-plan-region-with-no-country-is-refused',
        create(body()),
        { as: NO_REGION },
      );
      step(
        '319-create-a-plan-country-team-with-no-country-is-refused',
        create(body()),
        { as: NO_COUNTRY },
      );
      step(
        '320-create-a-plan-the-store-refuses-the-plan-and-nothing-is-written',
        create(body()),
        {
          around: refusingWrites(sideConnection, plans, {
            name: { $ne: created },
          }),
        },
      );
      step(
        '321-create-a-plan-the-store-refuses-the-audit-row-and-the-plan-is-rolled-back',
        create(body()),
        {
          around: refusingWrites(sideConnection, audit, {
            action: { $ne: 'subscription_plan.created' },
          }),
        },
      );
      step(
        '322-create-a-plan-the-transaction-cannot-start-and-nothing-is-written',
        create(body()),
        { around: failing(() => failCalls(connection(), 'startSession', [1])) },
      );
    });

    // -----------------------------------------------------------------------
    // PUT plans/:id
    // -----------------------------------------------------------------------

    describe('update plan', () => {
      const path = (id: number | string) =>
        `${ROUTE}/plans/${typeof id === 'number' ? planAt(id) : id}`;
      const update = (id: number | string, body: unknown) =>
        put(path(id), body);
      const plans = () => collectionOf(SubscriptionPlan.name);
      const audit = () => collectionOf(AdminActivityEvent.name);
      const renamed = 'Synthetic Renamed By Test';

      step(
        '351-update-the-name',
        update(2, { name: 'Synthetic Plan Renamed' }),
      );
      step(
        '352-update-the-description',
        update(2, { description: 'Synthetic new description' }),
      );
      step('353-update-the-price', update(2, { price: 99 }));
      step('354-update-the-price-to-zero', update(2, { price: 0 }));
      step('355-update-the-currency', update(2, { currency: 'USD' }));
      step('356-update-the-cycle', update(2, { billing_cycle: 'yearly' }));
      step(
        '357-update-the-features',
        update(2, { features: ['Synthetic perk X'] }),
      );
      step(
        '358-update-the-features-to-an-empty-list',
        update(2, { features: [] }),
      );
      step('359-update-the-trial-days', update(2, { trial_days: 30 }));
      step('360-update-the-trial-days-to-zero', update(2, { trial_days: 0 }));
      step('361-update-is-active-to-false', update(2, { is_active: false }));
      step(
        '362-update-is-active-text-false-reads-as-false',
        update(2, { is_active: 'false' }),
      );
      step('363-update-is-active-to-true', update(4, { is_active: true }));
      step(
        '364-update-every-field-at-once',
        update(2, {
          name: 'Synthetic Plan Renamed',
          description: 'Synthetic new description',
          price: 99,
          currency: 'USD',
          billing_cycle: 'yearly',
          features: ['Synthetic perk X'],
          trial_days: 30,
          is_active: false,
        }),
      );
      step(
        '365-update-with-the-stored-values-writes-no-audit-row',
        update(2, { name: 'Synthetic Plan Quarterly', price: 129 }),
      );
      step('366-update-with-an-empty-body-writes-no-audit-row', update(2, {}));
      step(
        '367-update-an-unknown-plan-answers-404',
        update(planAt(60), { name: 'Synthetic Renamed' }),
      );
      step(
        '368-update-with-a-bad-id-is-refused-before-any-read',
        update('not-an-id', { name: 'Synthetic Renamed' }),
      );
      step(
        '369-update-with-a-negative-price-is-refused',
        update(2, { price: -1 }),
      );
      step(
        '370-update-with-a-cycle-outside-the-list-is-refused',
        update(2, { billing_cycle: 'weekly' }),
      );
      step(
        '371-update-with-an-unknown-field-is-refused',
        update(2, { colour: 'red' }),
      );
      step('372-update-thailand-team-is-allowed', update(2, { price: 99 }), {
        as: THAILAND,
      });
      step(
        '373-update-singapore-team-is-refused-the-thai-list',
        update(2, { price: 99 }),
        { as: SINGAPORE },
      );
      step(
        '374-update-region-with-thailand-is-allowed',
        update(2, { price: 99 }),
        {
          as: REGION,
        },
      );
      step(
        '375-update-region-with-no-country-is-refused',
        update(2, { price: 99 }),
        { as: NO_REGION },
      );
      step(
        '376-update-the-read-of-the-plan-fails-and-nothing-is-written',
        update(2, { price: 99 }),
        { around: failing(() => failWhenRun(planModel(), 'findById', [1])) },
      );
      step(
        '377-update-the-store-refuses-the-save-and-the-transaction-is-aborted',
        update(2, { name: renamed }),
        {
          around: refusingWrites(sideConnection, plans, {
            name: { $ne: renamed },
          }),
        },
      );
      step(
        '378-update-the-store-refuses-the-audit-row-and-the-save-is-rolled-back',
        update(2, { price: 99 }),
        {
          around: refusingWrites(sideConnection, audit, {
            action: { $ne: 'subscription_plan.updated' },
          }),
        },
      );
      step(
        '379-update-the-save-answering-no-plan-is-a-404-stand-in-answers-null',
        update(2, { price: 99 }),
        {
          around: failing(() =>
            answerWhenRun(planModel(), 'findByIdAndUpdate', [1], null),
          ),
        },
      );
    });

    // -----------------------------------------------------------------------
    // DELETE plans/:id
    // -----------------------------------------------------------------------

    describe('delete plan', () => {
      const path = (id: number | string) =>
        `${ROUTE}/plans/${typeof id === 'number' ? planAt(id) : id}`;
      const remove = (id: number | string) => del(path(id));
      const audit = () => collectionOf(AdminActivityEvent.name);

      step('401-delete-a-plan-with-no-subscription', remove(4));
      step(
        '402-delete-a-plan-with-active-subscriptions-is-allowed-and-leaves-them',
        remove(2),
      );
      step('403-delete-an-unknown-plan-answers-404', remove(planAt(60)));
      step(
        '404-delete-with-a-bad-id-is-refused-before-any-read',
        remove('not-an-id'),
      );
      step('405-delete-thailand-team-is-allowed', remove(4), { as: THAILAND });
      step('406-delete-singapore-team-is-refused-the-thai-list', remove(4), {
        as: SINGAPORE,
      });
      step('407-delete-region-with-thailand-is-allowed', remove(4), {
        as: REGION,
      });
      step('408-delete-region-with-no-country-is-refused', remove(4), {
        as: NO_REGION,
      });
      step(
        '409-delete-the-read-of-the-plan-fails-and-nothing-is-written',
        remove(4),
        { around: failing(() => failWhenRun(planModel(), 'findById', [1])) },
      );
      step(
        '410-delete-the-delete-fails-and-the-transaction-is-aborted',
        remove(4),
        { around: failing(() => failWhenRun(planModel(), 'deleteOne', [1])) },
      );
      step(
        '411-delete-the-store-refuses-the-audit-row-and-the-plan-is-kept',
        remove(4),
        {
          around: refusingWrites(sideConnection, audit, {
            action: { $ne: 'subscription_plan.deleted' },
          }),
        },
      );
      step(
        '412-delete-that-matches-no-plan-is-a-404-stand-in-answers-zero-deleted',
        remove(4),
        {
          around: failing(() =>
            answerWhenRun(planModel(), 'deleteOne', [1], { deletedCount: 0 }),
          ),
        },
      );
    });

    // -----------------------------------------------------------------------
    // GET subscriptions
    // -----------------------------------------------------------------------

    describe('subscription list', () => {
      const list = (query = '') => get(`${ROUTE}/subscriptions${query}`);

      step(
        '501-list-every-subscription-newest-first-with-its-member-and-plan',
        list(),
      );
      step('502-list-with-no-subscription-answers-an-empty-page', list(), {
        edit: only({ subscriptions: [] }),
      });
      step('503-list-page-2-of-limit-3', list('?page=2&limit=3'));
      step(
        '504-list-limit-1-keeps-one-row-and-counts-them-all',
        list('?limit=1'),
      );
      step('505-list-limit-over-100-reads-as-100', list('?limit=500'));
      step('506-list-limit-0-reads-as-the-default-20', list('?limit=0'));
      step('507-list-page-0-reads-as-page-1', list('?page=0'));
      step('508-list-a-negative-limit-reads-as-1', list('?limit=-5'));
      step(
        '509-list-a-limit-that-is-not-a-number-is-refused',
        list('?limit=abc'),
      );
      step(
        '510-list-a-page-that-is-not-a-number-is-refused',
        list('?page=abc'),
      );
      step('511-list-status-active', list('?status=active'));
      step('512-list-status-paused', list('?status=paused'));
      step('513-list-status-cancelled', list('?status=cancelled'));
      step('514-list-status-expired', list('?status=expired'));
      step(
        '515-list-a-status-outside-the-list-is-refused',
        list('?status=frozen'),
      );
      step(
        '516-list-one-plan-skips-a-subscription-that-holds-its-plan-as-text',
        list(`?planId=${planAt(2)}`),
      );
      step(
        '517-list-a-plan-id-that-is-not-an-id-is-refused',
        list('?planId=not-an-id'),
      );
      step(
        '518-list-one-member-finds-the-subscription-stored-with-the-member-as-text',
        list(`?userId=${hex(memberId(2))}`),
      );
      step(
        '519-list-one-member-with-two-subscriptions',
        list(`?userId=${hex(memberId(1))}`),
      );
      step(
        '520-list-a-user-id-that-is-not-an-id-is-refused',
        list('?userId=not-an-id'),
      );
      step('521-list-search-matches-an-email-only', list('?search=member.1'));
      step(
        '522-list-search-matches-a-username-only',
        list('?search=synthetic_two'),
      );
      step('523-list-search-ignores-case', list('?search=SYNTHETIC_TWO'));
      step(
        '524-list-search-trims-the-text',
        list('?search=%20%20member.3%20%20'),
      );
      step(
        '525-list-search-with-no-match-is-empty',
        list('?search=nothing-matches'),
      );
      step(
        '526-list-search-status-and-plan-together',
        list(`?search=member&status=active&planId=${planAt(1)}`),
      );
      step(
        '527-list-search-and-one-member-together-keep-both',
        list(`?search=member.1&userId=${hex(memberId(1))}`),
      );
      step(
        '528-list-search-and-another-member-together-is-empty',
        list(`?search=member.1&userId=${hex(memberId(2))}`),
      );
      step('529-list-thailand-team-sees-its-members-in-both-id-forms', list(), {
        as: THAILAND,
      });
      step('530-list-singapore-team-sees-only-its-member', list(), {
        as: SINGAPORE,
      });
      step('531-list-vietnam-team-sees-its-members', list(), { as: VIETNAM });
      step('532-list-region-sees-the-members-of-its-countries', list(), {
        as: REGION,
      });
      step(
        '533-list-region-with-no-country-lists-nothing-and-reads-nothing',
        list(),
        { as: NO_REGION },
      );
      step(
        '534-list-country-team-with-no-country-lists-nothing-and-reads-nothing',
        list(),
        { as: NO_COUNTRY },
      );
      step(
        '535-list-thailand-team-search-keeps-the-market-and-the-text',
        list('?search=member'),
        { as: THAILAND },
      );
      step(
        '536-list-thailand-team-search-for-a-member-of-another-market-is-empty',
        list('?search=synthetic_four'),
        { as: THAILAND },
      );
      step(
        '537-list-thailand-team-with-status-and-plan',
        list(`?status=active&planId=${planAt(1)}`),
        { as: THAILAND },
      );
      step(
        '538-list-thailand-team-for-one-member-of-another-market-is-empty',
        list(`?userId=${hex(memberId(4))}`),
        { as: THAILAND },
      );
      step(
        '539-list-thailand-team-for-one-of-its-members',
        list(`?userId=${hex(memberId(1))}`),
        { as: THAILAND },
      );
      step('540-list-the-subscription-read-fails-answers-500', list(), {
        around: failing(() => failWhenRun(subscriptionModel(), 'find', [1])),
      });
      step('541-list-the-count-fails-answers-500', list(), {
        around: failing(() =>
          failWhenRun(subscriptionModel(), 'countDocuments', [1]),
        ),
      });
      step(
        '542-list-the-read-of-the-holders-fails-answers-500',
        list('?search=member'),
        {
          around: failing(() =>
            failWhenRun(subscriptionModel(), 'aggregate', [1]),
          ),
        },
      );
      step(
        '543-list-the-member-scope-read-fails-answers-500',
        list('?search=member'),
        {
          around: failing(() => failWhenRun(userModel(), 'find', [1])),
        },
      );
      step(
        '544-list-head-office-answers-500-when-a-row-holds-a-member-value-that-is-no-id',
        list(),
        { edit: withStray },
      );
      step('545-list-thailand-team-leaves-out-a-stray-row', list(), {
        as: THAILAND,
        edit: withStray,
      });
      step(
        '546-list-head-office-search-leaves-out-a-stray-row-and-answers',
        list('?search=member'),
        { edit: withStray },
      );
    });

    // -----------------------------------------------------------------------
    // GET subscriptions/:id
    // -----------------------------------------------------------------------

    describe('one subscription', () => {
      const one = (id: number | string) =>
        get(
          `${ROUTE}/subscriptions/${typeof id === 'number' ? subAt(id) : id}`,
        );

      step(
        '601-detail-one-subscription-with-its-member-market-and-plan',
        one(1),
      );
      step('602-detail-a-subscription-stored-with-the-member-as-text', one(2));
      step('603-detail-a-paused-subscription', one(3));
      step(
        '604-detail-a-row-whose-member-value-is-no-id-answers-500-for-head-office',
        one(7),
        { edit: withStray },
      );
      step(
        '605-detail-a-row-of-a-member-whose-row-is-gone-for-head-office',
        one(10),
      );
      step('606-detail-an-unknown-subscription-answers-404', one(subAt(60)));
      step(
        '607-detail-with-a-bad-id-is-refused-before-any-read',
        one('not-an-id'),
      );
      step(
        '608-detail-thailand-team-reads-a-thai-members-subscription',
        one(1),
        {
          as: THAILAND,
        },
      );
      step(
        '609-detail-thailand-team-reads-one-stored-with-the-member-as-text',
        one(2),
        {
          as: THAILAND,
        },
      );
      step('610-detail-thailand-team-reads-a-member-with-no-market', one(3), {
        as: THAILAND,
      });
      step('611-detail-thailand-team-is-refused-a-singapore-members', one(4), {
        as: THAILAND,
      });
      step(
        '612-detail-thailand-team-meets-the-same-500-before-the-scope-check',
        one(7),
        { as: THAILAND, edit: withStray },
      );
      step(
        '613-detail-thailand-team-is-refused-a-member-whose-row-is-gone',
        one(10),
        {
          as: THAILAND,
        },
      );
      step(
        '614-detail-singapore-team-is-refused-a-member-with-no-market',
        one(3),
        {
          as: SINGAPORE,
        },
      );
      step('615-detail-region-reads-a-member-of-its-countries', one(5), {
        as: REGION,
      });
      step('616-detail-region-with-no-country-is-refused', one(1), {
        as: NO_REGION,
      });
      step('617-detail-country-team-with-no-country-is-refused', one(1), {
        as: NO_COUNTRY,
      });
      step('618-detail-the-read-fails-answers-500', one(1), {
        around: failing(() =>
          failWhenRun(subscriptionModel(), 'findById', [1]),
        ),
      });
      step('619-detail-the-populated-member-read-fails-answers-500', one(1), {
        around: failing(() => failWhenRun(userModel(), 'find', [1])),
      });
      step('620-detail-the-member-scope-read-fails-answers-500', one(1), {
        as: THAILAND,
        around: failing(() => failWhenRun(userModel(), 'find', [2])),
      });
    });

    // -----------------------------------------------------------------------
    // PUT subscriptions/:id/:action
    // -----------------------------------------------------------------------

    describe('subscription action', () => {
      const act = (id: number | string, action: string, body: Row = {}) =>
        put(
          `${ROUTE}/subscriptions/${typeof id === 'number' ? subAt(id) : id}/${action}`,
          body,
        );
      const subscriptions = () => collectionOf(Subscription.name);

      step('701-cancel-an-active-subscription', act(1, 'cancel'));
      step('702-cancel-a-paused-subscription', act(3, 'cancel'));
      step('703-cancel-an-expired-subscription', act(6, 'cancel'));
      step('704-cancel-a-cancelled-subscription-is-refused', act(5, 'cancel'));
      step('705-pause-an-active-subscription', act(1, 'pause'));
      step('706-pause-a-paused-subscription-is-refused', act(3, 'pause'));
      step('707-pause-a-cancelled-subscription-is-refused', act(5, 'pause'));
      step('708-resume-a-paused-subscription', act(3, 'resume'));
      step('709-resume-an-active-subscription-is-refused', act(1, 'resume'));
      step('710-resume-a-cancelled-subscription-is-refused', act(5, 'resume'));
      step(
        '711-extend-an-active-subscription-by-the-default-30-days',
        act(1, 'extend'),
      );
      step('712-extend-by-7-days', act(1, 'extend', { days: 7 }));
      step(
        '713-extend-a-cancelled-subscription-too-there-is-no-status-check',
        act(5, 'extend', { days: 7 }),
      );
      step('714-extend-by-zero-days-is-refused', act(1, 'extend', { days: 0 }));
      step(
        '715-extend-by-a-negative-number-of-days-is-refused',
        act(1, 'extend', { days: -1 }),
      );
      step(
        '716-extend-by-days-that-are-not-a-number-is-refused',
        act(1, 'extend', { days: 'seven' }),
      );
      step(
        '717-an-action-outside-the-list-is-refused-before-the-read',
        act(1, 'refund'),
      );
      step(
        '718-an-action-outside-the-list-on-an-unknown-subscription-is-refused-first',
        act(subAt(60), 'refund'),
      );
      step('719-an-unknown-subscription-answers-404', act(subAt(60), 'pause'));
      step(
        '720-a-bad-subscription-id-is-refused-before-any-read',
        act('not-an-id', 'pause'),
      );
      step(
        '721-an-unknown-field-is-refused',
        act(1, 'pause', { colour: 'red' }),
      );
      step(
        '722-thailand-team-pauses-a-thai-members-subscription',
        act(1, 'pause'),
        {
          as: THAILAND,
        },
      );
      step(
        '723-thailand-team-pauses-one-stored-with-the-member-as-text',
        act(2, 'pause'),
        {
          as: THAILAND,
        },
      );
      step(
        '724-thailand-team-is-refused-a-singapore-members-subscription',
        act(4, 'pause'),
        {
          as: THAILAND,
        },
      );
      step('725-thailand-team-is-refused-a-stray-row', act(7, 'pause'), {
        as: THAILAND,
        edit: withStray,
      });
      step(
        '732-head-office-pauses-a-stray-row-there-is-no-scope-check',
        act(7, 'pause'),
        { edit: withStray },
      );
      step(
        '726-thailand-team-is-refused-a-member-whose-row-is-gone',
        act(10, 'pause'),
        {
          as: THAILAND,
        },
      );
      step(
        '727-thailand-team-is-refused-before-the-status-is-checked',
        act(4, 'cancel'),
        {
          as: THAILAND,
        },
      );
      step('728-region-with-no-country-is-refused', act(1, 'pause'), {
        as: NO_REGION,
      });
      step('729-the-read-fails-answers-500', act(1, 'pause'), {
        around: failing(() =>
          failWhenRun(subscriptionModel(), 'findById', [1]),
        ),
      });
      step('730-the-member-scope-read-fails-answers-500', act(1, 'pause'), {
        as: THAILAND,
        around: failing(() => failWhenRun(userModel(), 'find', [1])),
      });
      step('731-the-store-refuses-the-save-answers-500', act(1, 'cancel'), {
        around: refusingWrites(sideConnection, subscriptions, {
          status: { $ne: 'cancelled' },
        }),
      });
    });

    // -----------------------------------------------------------------------
    // A country team and no subscription at all: the holders are an empty list
    // and no member is read.
    // -----------------------------------------------------------------------

    describe('no subscription for a country team', () => {
      const none = only({ subscriptions: [] });
      step(
        '116-stats-thailand-team-with-no-subscription-reads-no-member-and-answers-zero',
        get(`${ROUTE}/stats`),
        { as: THAILAND, edit: none },
      );
      step(
        '214-plans-thailand-team-with-no-subscription-reads-no-member-and-counts-zero',
        get(`${ROUTE}/plans`),
        { as: THAILAND, edit: none },
      );
      step(
        '547-list-thailand-team-with-no-subscription-reads-no-member-and-lists-nothing',
        get(`${ROUTE}/subscriptions`),
        { as: THAILAND, edit: none },
      );
    });

    describe('one clause at a time', () => {
      // Member 10 (its id holds the letter a) has a subscription that holds the
      // member as UPPER-CASE hex text: an id in any case is an id for the scope
      // check. (An id of digits only would read the same in either case.)
      const upperText = addRows({
        users: [member(10, 'TH')],
        subscriptions: [
          subscription(11, hex(memberId(10)).toUpperCase(), 1, {
            createdAt: at('2026-11-02T06:00:00.000Z'),
          }),
        ],
      });
      step(
        '548-list-a-negative-page-reads-as-page-1',
        get(`${ROUTE}/subscriptions?page=-5`),
      );
      step(
        '380-update-the-name-to-an-empty-text-is-saved',
        put(`${ROUTE}/plans/${planAt(2)}`, { name: '' }),
      );
      step(
        '381-update-the-description-to-an-empty-text-is-saved',
        put(`${ROUTE}/plans/${planAt(2)}`, { description: '' }),
      );
      step(
        '382-update-the-currency-to-an-empty-text-is-saved',
        put(`${ROUTE}/plans/${planAt(2)}`, { currency: '' }),
      );
      step(
        '621-detail-thailand-team-is-refused-a-subscription-whose-upper-case-member-text-the-populate-cannot-match',
        get(`${ROUTE}/subscriptions/${subAt(11)}`),
        { as: THAILAND, edit: upperText },
      );
      step(
        '733-thailand-team-pauses-a-subscription-stored-with-the-member-as-upper-case-text',
        put(`${ROUTE}/subscriptions/${subAt(11)}/pause`, {}),
        { as: THAILAND, edit: upperText },
      );
      // Member 10 holds three subscriptions: as an ObjectId, as lower-case
      // text and as upper-case text. The id in the query is read in any case.
      const oneMemberThreeForms = addRows({
        users: [member(10, 'TH')],
        subscriptions: [
          subscription(11, 10, 1, {
            createdAt: at('2026-11-02T06:00:00.000Z'),
          }),
          subscription(12, hex(memberId(10)), 2, {
            createdAt: at('2026-11-02T07:00:00.000Z'),
          }),
          subscription(13, hex(memberId(10)).toUpperCase(), 3, {
            createdAt: at('2026-11-02T08:00:00.000Z'),
          }),
        ],
      });
      step(
        '549-list-region-with-no-country-answers-the-empty-list-before-it-reads-the-filters',
        get(`${ROUTE}/subscriptions?status=bogus`),
        { as: NO_REGION },
      );
      step(
        '550-list-a-user-id-with-a-hex-prefix-passes-the-query-check-and-is-refused-by-the-service',
        get(`${ROUTE}/subscriptions?userId=0x${'a'.repeat(22)}`),
      );
      step(
        '551-list-one-member-by-an-id-in-upper-case-finds-the-object-id-and-the-lower-case-text-and-not-the-upper-case-text',
        get(`${ROUTE}/subscriptions?userId=${hex(memberId(10)).toUpperCase()}`),
        { edit: oneMemberThreeForms },
      );
      step(
        '383-update-a-plan-changed-after-the-read-is-read-again-so-the-audit-row-names-the-new-old-price',
        put(`${ROUTE}/plans/${planAt(2)}`, { price: 99 }),
        {
          around: (go) =>
            beforeRun(
              planModel(),
              'findByIdAndUpdate',
              () =>
                sideConnection()
                  .collection(collectionOf(SubscriptionPlan.name))
                  .updateOne({ _id: planId(2) }, { $set: { price: 777 } }),
              go,
            ),
        },
      );
    });
  },
);
