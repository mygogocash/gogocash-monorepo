import path from 'node:path';

import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { Pool } from 'pg';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import { UserReadPort } from 'src/user/user-read.port';
import { UserDataModule } from 'src/user/user-data.module';

import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  pgAdminRecordedHttp,
  withRefusedPgWrites,
} from '../admin-f5-pg-recording-kit';
import { replacePgSubscriptionWorld } from '../admin-f5-subscriptions-pg.helpers';
import {
  RECORDING_ADMIN,
  RecordedAnswerInterceptor,
  asCaller,
  fixedId,
  pinObjectIds,
  setStepClock,
  type Row,
} from '../membership/testing/recording-kit';
import { SUBSCRIPTION_PLANS_PORT_PROVIDER } from './subscription-plans.mongo.adapter';
import { PostgresSubscriptionPlansAdapter } from './subscription-plans.postgres.adapter';
import { SubscriptionsController } from './subscriptions.controller';
import { SUBSCRIPTIONS_PORT_PROVIDER } from './subscriptions.mongo.adapter';
import { PostgresSubscriptionsAdapter } from './subscriptions.postgres.adapter';
import { SubscriptionsService } from './subscriptions.service';

@Module({
  imports: [AdminScopeModule, UserDataModule, AdminGuardAccountsModule],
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
class SubscriptionsPgRecordedModule {}

const ROUTE = '/admin/subscription';
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const at = (iso: string) => new Date(iso);

const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });
const put = (p: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: p,
  body,
});
const post = (p: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: p,
  body,
});
const del = (p: string): RecordedRequest => ({ method: 'DELETE', path: p });

const memberId = (n: number) => fixedId(1, n);
const planId = (n: number) => fixedId(5, n);
const subId = (n: number) => fixedId(6, n);
const hex = (id: { toHexString(): string }) => id.toHexString();
const planAt = (n: number) => hex(planId(n));
const subAt = (n: number) => hex(subId(n));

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

const stray = subscription(7, 'not-an-id', 1, {
  createdAt: at('2026-11-04T05:00:00.000Z'),
});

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

const only = (rows: Partial<World>) => (w: World) => ({ ...w, ...rows });
const addRows = (rows: Partial<World>) => (w: World) => ({
  users: [...w.users, ...(rows.users ?? [])],
  plans: [...w.plans, ...(rows.plans ?? [])],
  subscriptions: [...w.subscriptions, ...(rows.subscriptions ?? [])],
});
const withStray = addRows({ subscriptions: [stray] });

type SubAdapterMethod =
  | 'countByStatus'
  | 'planRevenue'
  | 'countByPlan'
  | 'holders'
  | 'listNewestFirst'
  | 'count'
  | 'findById'
  | 'change';

type PlanAdapterMethod =
  'listCheapestFirst' | 'create' | 'findById' | 'update' | 'deleteById';

type FailSpec =
  | { kind: 'sub'; method: SubAdapterMethod }
  | { kind: 'plan'; method: PlanAdapterMethod }
  | { kind: 'planReturn'; method: 'update' | 'deleteById'; value: unknown }
  | { kind: 'userRead'; call?: number }
  | { kind: 'tx' }
  | { kind: 'refuseTable'; table: string };

type StepOptions = {
  edit?: (w: World) => World;
  as?: Row;
  fail?: FailSpec;
  rivalPlanPrice?: number;
};
type Step = [name: string, req: RecordedRequest, opts?: StepOptions];

const stats = get(`${ROUTE}/stats`);
const plansList = get(`${ROUTE}/plans`);
const created = 'Synthetic Plan Created';
const planBody = (more: Row = {}) => ({
  name: created,
  description: 'Synthetic description',
  price: 59,
  billing_cycle: 'monthly',
  ...more,
});
const createPlan = (b: unknown) => post(`${ROUTE}/plans`, b);
const updatePlan = (id: number | string, body: unknown) =>
  put(`${ROUTE}/plans/${typeof id === 'number' ? planAt(id) : id}`, body);
const deletePlan = (id: number | string) =>
  del(`${ROUTE}/plans/${typeof id === 'number' ? planAt(id) : id}`);
const subList = (query = '') => get(`${ROUTE}/subscriptions${query}`);
const subOne = (id: number | string) =>
  get(`${ROUTE}/subscriptions/${typeof id === 'number' ? subAt(id) : id}`);
const subAct = (id: number | string, action: string, body: Row = {}) =>
  put(
    `${ROUTE}/subscriptions/${typeof id === 'number' ? subAt(id) : id}/${action}`,
    body,
  );
const none = only({ subscriptions: [] });
const upperText = addRows({
  users: [member(10, 'TH')],
  subscriptions: [
    subscription(11, hex(memberId(10)).toUpperCase(), 1, {
      createdAt: at('2026-11-02T06:00:00.000Z'),
    }),
  ],
});
const oneMemberThreeForms = addRows({
  users: [member(10, 'TH')],
  subscriptions: [
    subscription(11, 10, 1, { createdAt: at('2026-11-02T06:00:00.000Z') }),
    subscription(12, hex(memberId(10)), 2, {
      createdAt: at('2026-11-02T07:00:00.000Z'),
    }),
    subscription(13, hex(memberId(10)).toUpperCase(), 3, {
      createdAt: at('2026-11-02T08:00:00.000Z'),
    }),
  ],
});

const STEPS: Step[] = [
  [
    '001-support-reading-the-plan-list-is-refused',
    get(`${ROUTE}/plans`),
    { as: { role: 'support' } },
  ],
  [
    '002-approver-saving-a-plan-is-refused-before-its-body-is-read',
    post(`${ROUTE}/plans`, { name: 123 }),
    { as: { role: 'approver' } },
  ],
  [
    '003-viewer-reading-the-subscription-list-is-refused',
    get(`${ROUTE}/subscriptions`),
    { as: { role: 'viewer' } },
  ],
  [
    '004-creating-a-plan-with-no-admin-identity-is-refused-before-any-write',
    post(`${ROUTE}/plans`, {
      name: 'Synthetic Plan Created',
      description: 'Synthetic',
      price: 1,
      billing_cycle: 'monthly',
    }),
    { as: { sub: undefined } },
  ],
  [
    '005-saving-a-plan-with-no-admin-identity-is-refused-before-any-write',
    put(`${ROUTE}/plans/${planAt(1)}`, { price: 1 }),
    { as: { sub: undefined } },
  ],
  [
    '006-deleting-a-plan-with-no-admin-identity-is-refused-before-any-write',
    del(`${ROUTE}/plans/${planAt(4)}`),
    { as: { sub: undefined } },
  ],
  [
    '007-reading-one-subscription-with-no-admin-identity-is-refused',
    get(`${ROUTE}/subscriptions/${subAt(1)}`),
    { as: { sub: undefined } },
  ],
  [
    '008-acting-on-a-subscription-with-no-admin-identity-is-refused',
    put(`${ROUTE}/subscriptions/${subAt(1)}/pause`, {}),
    { as: { sub: undefined } },
  ],

  [
    '101-stats-head-office-counts-every-status-and-sums-the-active-plan-prices',
    stats,
  ],
  [
    '102-stats-thailand-team-counts-its-members-in-both-id-forms',
    stats,
    { as: THAILAND },
  ],
  ['103-stats-singapore-team-counts-only-its-member', stats, { as: SINGAPORE }],
  [
    '104-stats-vietnam-team-has-no-active-subscription-so-no-revenue',
    stats,
    { as: VIETNAM },
  ],
  [
    '105-stats-region-counts-the-members-of-its-countries',
    stats,
    { as: REGION },
  ],
  [
    '106-stats-region-with-no-country-counts-nothing-and-reads-nothing',
    stats,
    { as: NO_REGION },
  ],
  [
    '107-stats-country-team-with-no-country-counts-nothing-and-reads-nothing',
    stats,
    { as: NO_COUNTRY },
  ],
  [
    '108-stats-with-no-subscription-answers-zero-revenue',
    stats,
    { edit: only({ subscriptions: [] }) },
  ],
  [
    '109-stats-a-subscription-whose-plan-is-gone-adds-no-revenue',
    stats,
    { edit: only({ plans: [] }) },
  ],
  [
    '110-stats-status-count-read-fails-answers-500',
    stats,
    { fail: { kind: 'sub', method: 'countByStatus' } },
  ],
  [
    '111-stats-revenue-read-fails-answers-500',
    stats,
    { fail: { kind: 'sub', method: 'planRevenue' } },
  ],
  [
    '112-stats-the-read-of-the-members-holding-subscriptions-fails-answers-500',
    stats,
    { as: THAILAND, fail: { kind: 'sub', method: 'holders' } },
  ],
  [
    '113-stats-the-member-scope-read-fails-answers-500',
    stats,
    { as: THAILAND, fail: { kind: 'userRead' } },
  ],
  ['114-stats-head-office-counts-a-stray-row-too', stats, { edit: withStray }],
  [
    '115-stats-thailand-team-leaves-out-a-stray-row',
    stats,
    { as: THAILAND, edit: withStray },
  ],
  [
    '116-stats-thailand-team-with-no-subscription-reads-no-member-and-answers-zero',
    stats,
    { as: THAILAND, edit: none },
  ],

  [
    '201-plans-lists-every-plan-cheapest-first-with-its-active-subscribers',
    plansList,
  ],
  [
    '202-plans-thailand-team-counts-its-members-subscribers',
    plansList,
    { as: THAILAND },
  ],
  [
    '203-plans-singapore-team-counts-only-its-member',
    plansList,
    { as: SINGAPORE },
  ],
  [
    '204-plans-region-with-no-country-lists-every-plan-at-zero-and-reads-no-member',
    plansList,
    { as: NO_REGION },
  ],
  [
    '205-plans-country-team-with-no-country-lists-every-plan-at-zero',
    plansList,
    { as: NO_COUNTRY },
  ],
  [
    '206-plans-with-no-plan-answers-an-empty-list',
    plansList,
    { edit: only({ plans: [] }) },
  ],
  [
    '207-plans-add-up-a-plan-stored-once-as-an-id-and-once-as-text',
    plansList,
    {
      edit: addRows({
        subscriptions: [
          subscription(11, 6, hex(planId(1)), {
            createdAt: at('2026-11-01T06:00:00.000Z'),
          }),
        ],
      }),
    },
  ],
  [
    '208-plans-read-fails-answers-500',
    plansList,
    { fail: { kind: 'plan', method: 'listCheapestFirst' } },
  ],
  [
    '209-plans-subscriber-count-read-fails-answers-500',
    plansList,
    { fail: { kind: 'sub', method: 'countByPlan' } },
  ],
  [
    '210-plans-the-read-of-the-members-holding-subscriptions-fails-answers-500',
    plansList,
    { as: THAILAND, fail: { kind: 'sub', method: 'holders' } },
  ],
  [
    '211-plans-the-member-scope-read-fails-answers-500',
    plansList,
    { as: THAILAND, fail: { kind: 'userRead' } },
  ],
  [
    '212-plans-head-office-counts-a-stray-row-too',
    plansList,
    { edit: withStray },
  ],
  [
    '213-plans-thailand-team-leaves-out-a-stray-row',
    plansList,
    { as: THAILAND, edit: withStray },
  ],
  [
    '214-plans-thailand-team-with-no-subscription-reads-no-member-and-counts-zero',
    plansList,
    { as: THAILAND, edit: none },
  ],

  [
    '301-create-a-plan-with-every-field',
    createPlan(
      planBody({
        currency: 'USD',
        features: ['Synthetic perk A', 'Synthetic perk B'],
        trial_days: 14,
        is_active: false,
        billing_cycle: 'yearly',
      }),
    ),
  ],
  [
    '302-create-a-plan-with-only-the-required-fields-takes-every-default',
    createPlan(planBody()),
  ],
  [
    '303-create-a-plan-with-is-active-text-true-reads-as-true',
    createPlan(planBody({ is_active: 'true' })),
  ],
  [
    '304-create-a-plan-with-is-active-text-false-reads-as-false',
    createPlan(planBody({ is_active: 'false' })),
  ],
  [
    '305-create-a-plan-with-a-quarterly-cycle',
    createPlan(planBody({ billing_cycle: 'quarterly' })),
  ],
  [
    '306-create-a-plan-with-a-price-of-zero',
    createPlan(planBody({ price: 0 })),
  ],
  [
    '307-create-a-plan-with-no-name-is-refused',
    createPlan({
      description: 'Synthetic',
      price: 1,
      billing_cycle: 'monthly',
    }),
  ],
  [
    '308-create-a-plan-with-no-description-is-refused',
    createPlan({ name: created, price: 1, billing_cycle: 'monthly' }),
  ],
  [
    '309-create-a-plan-with-no-price-is-refused',
    createPlan({
      name: created,
      description: 'Synthetic',
      billing_cycle: 'monthly',
    }),
  ],
  [
    '310-create-a-plan-with-a-negative-price-is-refused',
    createPlan(planBody({ price: -1 })),
  ],
  [
    '311-create-a-plan-with-a-cycle-outside-the-list-is-refused',
    createPlan(planBody({ billing_cycle: 'weekly' })),
  ],
  [
    '312-create-a-plan-with-negative-trial-days-is-refused',
    createPlan(planBody({ trial_days: -1 })),
  ],
  [
    '313-create-a-plan-with-features-that-are-not-a-list-is-refused',
    createPlan(planBody({ features: 'perk' })),
  ],
  [
    '314-create-a-plan-with-an-unknown-field-is-refused',
    createPlan(planBody({ colour: 'red' })),
  ],
  [
    '315-create-a-plan-thailand-team-is-allowed',
    createPlan(planBody()),
    { as: THAILAND },
  ],
  [
    '316-create-a-plan-singapore-team-is-refused-the-thai-list',
    createPlan(planBody()),
    { as: SINGAPORE },
  ],
  [
    '317-create-a-plan-region-with-thailand-is-allowed',
    createPlan(planBody()),
    { as: REGION },
  ],
  [
    '318-create-a-plan-region-with-no-country-is-refused',
    createPlan(planBody()),
    { as: NO_REGION },
  ],
  [
    '319-create-a-plan-country-team-with-no-country-is-refused',
    createPlan(planBody()),
    { as: NO_COUNTRY },
  ],
  [
    '320-create-a-plan-the-store-refuses-the-plan-and-nothing-is-written',
    createPlan(planBody()),
    { fail: { kind: 'refuseTable', table: 'subscription_plans' } },
  ],
  [
    '321-create-a-plan-the-store-refuses-the-audit-row-and-the-plan-is-rolled-back',
    createPlan(planBody()),
    { fail: { kind: 'refuseTable', table: 'admin_activity_events' } },
  ],
  [
    '322-create-a-plan-the-transaction-cannot-start-and-nothing-is-written',
    createPlan(planBody()),
    { fail: { kind: 'tx' } },
  ],

  ['351-update-the-name', updatePlan(2, { name: 'Synthetic Plan Renamed' })],
  [
    '352-update-the-description',
    updatePlan(2, { description: 'Synthetic new description' }),
  ],
  ['353-update-the-price', updatePlan(2, { price: 99 })],
  ['354-update-the-price-to-zero', updatePlan(2, { price: 0 })],
  ['355-update-the-currency', updatePlan(2, { currency: 'USD' })],
  ['356-update-the-cycle', updatePlan(2, { billing_cycle: 'yearly' })],
  [
    '357-update-the-features',
    updatePlan(2, { features: ['Synthetic perk X'] }),
  ],
  ['358-update-the-features-to-an-empty-list', updatePlan(2, { features: [] })],
  ['359-update-the-trial-days', updatePlan(2, { trial_days: 30 })],
  ['360-update-the-trial-days-to-zero', updatePlan(2, { trial_days: 0 })],
  ['361-update-is-active-to-false', updatePlan(2, { is_active: false })],
  [
    '362-update-is-active-text-false-reads-as-false',
    updatePlan(2, { is_active: 'false' }),
  ],
  ['363-update-is-active-to-true', updatePlan(4, { is_active: true })],
  [
    '364-update-every-field-at-once',
    updatePlan(2, {
      name: 'Synthetic Plan Renamed',
      description: 'Synthetic new description',
      price: 99,
      currency: 'USD',
      billing_cycle: 'yearly',
      features: ['Synthetic perk X'],
      trial_days: 30,
      is_active: false,
    }),
  ],
  [
    '365-update-with-the-stored-values-writes-no-audit-row',
    updatePlan(2, { name: 'Synthetic Plan Quarterly', price: 129 }),
  ],
  ['366-update-with-an-empty-body-writes-no-audit-row', updatePlan(2, {})],
  [
    '367-update-an-unknown-plan-answers-404',
    updatePlan(planAt(60), { name: 'Synthetic Renamed' }),
  ],
  [
    '368-update-with-a-bad-id-is-refused-before-any-read',
    updatePlan('not-an-id', { name: 'Synthetic Renamed' }),
  ],
  ['369-update-with-a-negative-price-is-refused', updatePlan(2, { price: -1 })],
  [
    '370-update-with-a-cycle-outside-the-list-is-refused',
    updatePlan(2, { billing_cycle: 'weekly' }),
  ],
  [
    '371-update-with-an-unknown-field-is-refused',
    updatePlan(2, { colour: 'red' }),
  ],
  [
    '372-update-thailand-team-is-allowed',
    updatePlan(2, { price: 99 }),
    { as: THAILAND },
  ],
  [
    '373-update-singapore-team-is-refused-the-thai-list',
    updatePlan(2, { price: 99 }),
    { as: SINGAPORE },
  ],
  [
    '374-update-region-with-thailand-is-allowed',
    updatePlan(2, { price: 99 }),
    { as: REGION },
  ],
  [
    '375-update-region-with-no-country-is-refused',
    updatePlan(2, { price: 99 }),
    { as: NO_REGION },
  ],
  [
    '376-update-the-read-of-the-plan-fails-and-nothing-is-written',
    updatePlan(2, { price: 99 }),
    { fail: { kind: 'plan', method: 'findById' } },
  ],
  [
    '377-update-the-store-refuses-the-save-and-the-transaction-is-aborted',
    updatePlan(2, { name: 'Synthetic Renamed By Test' }),
    { fail: { kind: 'refuseTable', table: 'subscription_plans' } },
  ],
  [
    '378-update-the-store-refuses-the-audit-row-and-the-save-is-rolled-back',
    updatePlan(2, { price: 99 }),
    { fail: { kind: 'refuseTable', table: 'admin_activity_events' } },
  ],
  [
    '379-update-the-save-answering-no-plan-is-a-404-stand-in-answers-null',
    updatePlan(2, { price: 99 }),
    { fail: { kind: 'planReturn', method: 'update', value: null } },
  ],
  [
    '380-update-the-name-to-an-empty-text-is-saved',
    updatePlan(2, { name: '' }),
  ],
  [
    '381-update-the-description-to-an-empty-text-is-saved',
    updatePlan(2, { description: '' }),
  ],
  [
    '382-update-the-currency-to-an-empty-text-is-saved',
    updatePlan(2, { currency: '' }),
  ],
  [
    '383-update-a-plan-changed-after-the-read-is-read-again-so-the-audit-row-names-the-new-old-price',
    updatePlan(2, { price: 99 }),
    { rivalPlanPrice: 777 },
  ],

  ['401-delete-a-plan-with-no-subscription', deletePlan(4)],
  [
    '402-delete-a-plan-with-active-subscriptions-is-allowed-and-leaves-them',
    deletePlan(2),
  ],
  ['403-delete-an-unknown-plan-answers-404', deletePlan(planAt(60))],
  [
    '404-delete-with-a-bad-id-is-refused-before-any-read',
    deletePlan('not-an-id'),
  ],
  ['405-delete-thailand-team-is-allowed', deletePlan(4), { as: THAILAND }],
  [
    '406-delete-singapore-team-is-refused-the-thai-list',
    deletePlan(4),
    { as: SINGAPORE },
  ],
  ['407-delete-region-with-thailand-is-allowed', deletePlan(4), { as: REGION }],
  [
    '408-delete-region-with-no-country-is-refused',
    deletePlan(4),
    { as: NO_REGION },
  ],
  [
    '409-delete-the-read-of-the-plan-fails-and-nothing-is-written',
    deletePlan(4),
    { fail: { kind: 'plan', method: 'findById' } },
  ],
  [
    '410-delete-the-delete-fails-and-the-transaction-is-aborted',
    deletePlan(4),
    { fail: { kind: 'plan', method: 'deleteById' } },
  ],
  [
    '411-delete-the-store-refuses-the-audit-row-and-the-plan-is-kept',
    deletePlan(4),
    { fail: { kind: 'refuseTable', table: 'admin_activity_events' } },
  ],
  [
    '412-delete-that-matches-no-plan-is-a-404-stand-in-answers-zero-deleted',
    deletePlan(4),
    { fail: { kind: 'planReturn', method: 'deleteById', value: 0 } },
  ],

  [
    '501-list-every-subscription-newest-first-with-its-member-and-plan',
    subList(),
  ],
  [
    '502-list-with-no-subscription-answers-an-empty-page',
    subList(),
    { edit: only({ subscriptions: [] }) },
  ],
  ['503-list-page-2-of-limit-3', subList('?page=2&limit=3')],
  ['504-list-limit-1-keeps-one-row-and-counts-them-all', subList('?limit=1')],
  ['505-list-limit-over-100-reads-as-100', subList('?limit=500')],
  ['506-list-limit-0-reads-as-the-default-20', subList('?limit=0')],
  ['507-list-page-0-reads-as-page-1', subList('?page=0')],
  ['508-list-a-negative-limit-reads-as-1', subList('?limit=-5')],
  ['509-list-a-limit-that-is-not-a-number-is-refused', subList('?limit=abc')],
  ['510-list-a-page-that-is-not-a-number-is-refused', subList('?page=abc')],
  ['511-list-status-active', subList('?status=active')],
  ['512-list-status-paused', subList('?status=paused')],
  ['513-list-status-cancelled', subList('?status=cancelled')],
  ['514-list-status-expired', subList('?status=expired')],
  ['515-list-a-status-outside-the-list-is-refused', subList('?status=frozen')],
  [
    '516-list-one-plan-skips-a-subscription-that-holds-its-plan-as-text',
    subList(`?planId=${planAt(2)}`),
  ],
  [
    '517-list-a-plan-id-that-is-not-an-id-is-refused',
    subList('?planId=not-an-id'),
  ],
  [
    '518-list-one-member-finds-the-subscription-stored-with-the-member-as-text',
    subList(`?userId=${hex(memberId(2))}`),
  ],
  [
    '519-list-one-member-with-two-subscriptions',
    subList(`?userId=${hex(memberId(1))}`),
  ],
  [
    '520-list-a-user-id-that-is-not-an-id-is-refused',
    subList('?userId=not-an-id'),
  ],
  ['521-list-search-matches-an-email-only', subList('?search=member.1')],
  ['522-list-search-matches-a-username-only', subList('?search=synthetic_two')],
  ['523-list-search-ignores-case', subList('?search=SYNTHETIC_TWO')],
  ['524-list-search-trims-the-text', subList('?search=%20%20member.3%20%20')],
  [
    '525-list-search-with-no-match-is-empty',
    subList('?search=nothing-matches'),
  ],
  [
    '526-list-search-status-and-plan-together',
    subList(`?search=member&status=active&planId=${planAt(1)}`),
  ],
  [
    '527-list-search-and-one-member-together-keep-both',
    subList(`?search=member.1&userId=${hex(memberId(1))}`),
  ],
  [
    '528-list-search-and-another-member-together-is-empty',
    subList(`?search=member.1&userId=${hex(memberId(2))}`),
  ],
  [
    '529-list-thailand-team-sees-its-members-in-both-id-forms',
    subList(),
    { as: THAILAND },
  ],
  [
    '530-list-singapore-team-sees-only-its-member',
    subList(),
    { as: SINGAPORE },
  ],
  ['531-list-vietnam-team-sees-its-members', subList(), { as: VIETNAM }],
  [
    '532-list-region-sees-the-members-of-its-countries',
    subList(),
    { as: REGION },
  ],
  [
    '533-list-region-with-no-country-lists-nothing-and-reads-nothing',
    subList(),
    { as: NO_REGION },
  ],
  [
    '534-list-country-team-with-no-country-lists-nothing-and-reads-nothing',
    subList(),
    { as: NO_COUNTRY },
  ],
  [
    '535-list-thailand-team-search-keeps-the-market-and-the-text',
    subList('?search=member'),
    { as: THAILAND },
  ],
  [
    '536-list-thailand-team-search-for-a-member-of-another-market-is-empty',
    subList('?search=synthetic_four'),
    { as: THAILAND },
  ],
  [
    '537-list-thailand-team-with-status-and-plan',
    subList(`?status=active&planId=${planAt(1)}`),
    { as: THAILAND },
  ],
  [
    '538-list-thailand-team-for-one-member-of-another-market-is-empty',
    subList(`?userId=${hex(memberId(4))}`),
    { as: THAILAND },
  ],
  [
    '539-list-thailand-team-for-one-of-its-members',
    subList(`?userId=${hex(memberId(1))}`),
    { as: THAILAND },
  ],
  [
    '540-list-the-subscription-read-fails-answers-500',
    subList(),
    { fail: { kind: 'sub', method: 'listNewestFirst' } },
  ],
  [
    '541-list-the-count-fails-answers-500',
    subList(),
    { fail: { kind: 'sub', method: 'count' } },
  ],
  [
    '542-list-the-read-of-the-holders-fails-answers-500',
    subList('?search=member'),
    { fail: { kind: 'sub', method: 'holders' } },
  ],
  [
    '543-list-the-member-scope-read-fails-answers-500',
    subList('?search=member'),
    { fail: { kind: 'userRead' } },
  ],
  [
    '544-list-head-office-answers-500-when-a-row-holds-a-member-value-that-is-no-id',
    subList(),
    { edit: withStray },
  ],
  [
    '545-list-thailand-team-leaves-out-a-stray-row',
    subList(),
    { as: THAILAND, edit: withStray },
  ],
  [
    '546-list-head-office-search-leaves-out-a-stray-row-and-answers',
    subList('?search=member'),
    { edit: withStray },
  ],
  [
    '547-list-thailand-team-with-no-subscription-reads-no-member-and-lists-nothing',
    subList(),
    { as: THAILAND, edit: none },
  ],
  ['548-list-a-negative-page-reads-as-page-1', subList('?page=-5')],
  [
    '549-list-region-with-no-country-answers-the-empty-list-before-it-reads-the-filters',
    subList('?status=bogus'),
    { as: NO_REGION },
  ],
  [
    '550-list-a-user-id-with-a-hex-prefix-passes-the-query-check-and-is-refused-by-the-service',
    subList(`?userId=0x${'a'.repeat(22)}`),
  ],
  [
    '551-list-one-member-by-an-id-in-upper-case-finds-the-object-id-and-the-lower-case-text-and-not-the-upper-case-text',
    subList(`?userId=${hex(memberId(10)).toUpperCase()}`),
    { edit: oneMemberThreeForms },
  ],

  ['601-detail-one-subscription-with-its-member-market-and-plan', subOne(1)],
  ['602-detail-a-subscription-stored-with-the-member-as-text', subOne(2)],
  ['603-detail-a-paused-subscription', subOne(3)],
  [
    '604-detail-a-row-whose-member-value-is-no-id-answers-500-for-head-office',
    subOne(7),
    { edit: withStray },
  ],
  [
    '605-detail-a-row-of-a-member-whose-row-is-gone-for-head-office',
    subOne(10),
  ],
  ['606-detail-an-unknown-subscription-answers-404', subOne(subAt(60))],
  ['607-detail-with-a-bad-id-is-refused-before-any-read', subOne('not-an-id')],
  [
    '608-detail-thailand-team-reads-a-thai-members-subscription',
    subOne(1),
    { as: THAILAND },
  ],
  [
    '609-detail-thailand-team-reads-one-stored-with-the-member-as-text',
    subOne(2),
    { as: THAILAND },
  ],
  [
    '610-detail-thailand-team-reads-a-member-with-no-market',
    subOne(3),
    { as: THAILAND },
  ],
  [
    '611-detail-thailand-team-is-refused-a-singapore-members',
    subOne(4),
    { as: THAILAND },
  ],
  [
    '612-detail-thailand-team-meets-the-same-500-before-the-scope-check',
    subOne(7),
    { as: THAILAND, edit: withStray },
  ],
  [
    '613-detail-thailand-team-is-refused-a-member-whose-row-is-gone',
    subOne(10),
    { as: THAILAND },
  ],
  [
    '614-detail-singapore-team-is-refused-a-member-with-no-market',
    subOne(3),
    { as: SINGAPORE },
  ],
  [
    '615-detail-region-reads-a-member-of-its-countries',
    subOne(5),
    { as: REGION },
  ],
  [
    '616-detail-region-with-no-country-is-refused',
    subOne(1),
    { as: NO_REGION },
  ],
  [
    '617-detail-country-team-with-no-country-is-refused',
    subOne(1),
    { as: NO_COUNTRY },
  ],
  [
    '618-detail-the-read-fails-answers-500',
    subOne(1),
    { fail: { kind: 'sub', method: 'findById' } },
  ],
  [
    '619-detail-the-populated-member-read-fails-answers-500',
    subOne(1),
    { fail: { kind: 'sub', method: 'findById' } },
  ],
  [
    '620-detail-the-member-scope-read-fails-answers-500',
    subOne(1),
    { as: THAILAND, fail: { kind: 'userRead', call: 1 } },
  ],
  [
    '621-detail-thailand-team-is-refused-a-subscription-whose-upper-case-member-text-the-populate-cannot-match',
    subOne(11),
    { as: THAILAND, edit: upperText },
  ],

  ['701-cancel-an-active-subscription', subAct(1, 'cancel')],
  ['702-cancel-a-paused-subscription', subAct(3, 'cancel')],
  ['703-cancel-an-expired-subscription', subAct(6, 'cancel')],
  ['704-cancel-a-cancelled-subscription-is-refused', subAct(5, 'cancel')],
  ['705-pause-an-active-subscription', subAct(1, 'pause')],
  ['706-pause-a-paused-subscription-is-refused', subAct(3, 'pause')],
  ['707-pause-a-cancelled-subscription-is-refused', subAct(5, 'pause')],
  ['708-resume-a-paused-subscription', subAct(3, 'resume')],
  ['709-resume-an-active-subscription-is-refused', subAct(1, 'resume')],
  ['710-resume-a-cancelled-subscription-is-refused', subAct(5, 'resume')],
  [
    '711-extend-an-active-subscription-by-the-default-30-days',
    subAct(1, 'extend'),
  ],
  ['712-extend-by-7-days', subAct(1, 'extend', { days: 7 })],
  [
    '713-extend-a-cancelled-subscription-too-there-is-no-status-check',
    subAct(5, 'extend', { days: 7 }),
  ],
  ['714-extend-by-zero-days-is-refused', subAct(1, 'extend', { days: 0 })],
  [
    '715-extend-by-a-negative-number-of-days-is-refused',
    subAct(1, 'extend', { days: -1 }),
  ],
  [
    '716-extend-by-days-that-are-not-a-number-is-refused',
    subAct(1, 'extend', { days: 'seven' }),
  ],
  [
    '717-an-action-outside-the-list-is-refused-before-the-read',
    subAct(1, 'refund'),
  ],
  [
    '718-an-action-outside-the-list-on-an-unknown-subscription-is-refused-first',
    subAct(subAt(60), 'refund'),
  ],
  ['719-an-unknown-subscription-answers-404', subAct(subAt(60), 'pause')],
  [
    '720-a-bad-subscription-id-is-refused-before-any-read',
    subAct('not-an-id', 'pause'),
  ],
  ['721-an-unknown-field-is-refused', subAct(1, 'pause', { colour: 'red' })],
  [
    '722-thailand-team-pauses-a-thai-members-subscription',
    subAct(1, 'pause'),
    { as: THAILAND },
  ],
  [
    '723-thailand-team-pauses-one-stored-with-the-member-as-text',
    subAct(2, 'pause'),
    { as: THAILAND },
  ],
  [
    '724-thailand-team-is-refused-a-singapore-members-subscription',
    subAct(4, 'pause'),
    { as: THAILAND },
  ],
  [
    '725-thailand-team-is-refused-a-stray-row',
    subAct(7, 'pause'),
    { as: THAILAND, edit: withStray },
  ],
  [
    '726-thailand-team-is-refused-a-member-whose-row-is-gone',
    subAct(10, 'pause'),
    { as: THAILAND },
  ],
  [
    '727-thailand-team-is-refused-before-the-status-is-checked',
    subAct(4, 'cancel'),
    { as: THAILAND },
  ],
  [
    '728-region-with-no-country-is-refused',
    subAct(1, 'pause'),
    { as: NO_REGION },
  ],
  [
    '729-the-read-fails-answers-500',
    subAct(1, 'pause'),
    { fail: { kind: 'sub', method: 'change' } },
  ],
  [
    '730-the-member-scope-read-fails-answers-500',
    subAct(1, 'pause'),
    { as: THAILAND, fail: { kind: 'userRead' } },
  ],
  [
    '731-the-store-refuses-the-save-answers-500',
    subAct(1, 'cancel'),
    { fail: { kind: 'refuseTable', table: 'subscriptions' } },
  ],
  [
    '732-head-office-pauses-a-stray-row-there-is-no-scope-check',
    subAct(7, 'pause'),
    { edit: withStray },
  ],
  [
    '733-thailand-team-pauses-a-subscription-stored-with-the-member-as-upper-case-text',
    subAct(11, 'pause'),
    { as: THAILAND, edit: upperText },
  ],
];

describePgAdminF5Recorded(
  'admin subscriptions, PG19 recorded parity (#6402 Part 20)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let userRead: UserReadPort;
    let txPort: TransactionPort;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    beforeAll(async () => {
      const booted = await bootPgAdminApp({
        modules: [SubscriptionsPgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        schema,
      });
      closeApp = booted.close;
      pool = booted.pool;
      userRead = booted.app.get(UserReadPort);
      txPort = booted.app.get(TransactionPort);
      const runner = pgAdminRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(__dirname, '../../test-support/recorded/admin-subscriptions'),
        { pool: () => pool, schema },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed(),
            'admin-subscriptions',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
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
      setStepClock(name, STEP_BASE);
      pinObjectIds();

      const world = opts.edit ? opts.edit(baseWorld()) : baseWorld();
      await replacePgSubscriptionWorld(pool, schema, world);

      const spies: jest.SpyInstance[] = [];
      const subProto =
        PostgresSubscriptionsAdapter.prototype as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
      const planProto =
        PostgresSubscriptionPlansAdapter.prototype as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;

      if (opts.fail?.kind === 'sub') {
        spies.push(
          jest
            .spyOn(subProto, opts.fail.method)
            .mockRejectedValueOnce(new Error('pg down')),
        );
      } else if (opts.fail?.kind === 'plan') {
        spies.push(
          jest
            .spyOn(planProto, opts.fail.method)
            .mockRejectedValueOnce(new Error('pg down')),
        );
      } else if (opts.fail?.kind === 'planReturn') {
        spies.push(
          jest
            .spyOn(planProto, opts.fail.method)
            .mockResolvedValueOnce(opts.fail.value),
        );
      } else if (opts.fail?.kind === 'userRead') {
        spies.push(
          jest
            .spyOn(userRead, 'findMarketById')
            .mockRejectedValueOnce(new Error('pg down')),
          jest
            .spyOn(userRead, 'filterMemberIdsInScope')
            .mockRejectedValueOnce(new Error('pg down')),
          jest
            .spyOn(userRead, 'listMemberIdsBySearchAndMarket')
            .mockRejectedValueOnce(new Error('pg down')),
        );
      } else if (opts.fail?.kind === 'tx') {
        spies.push(
          jest.spyOn(txPort, 'run').mockRejectedValueOnce(new Error('pg down')),
        );
      }

      if (opts.rivalPlanPrice !== undefined) {
        const orig = planProto.update;
        const newPrice = opts.rivalPlanPrice;
        let armed = true;
        spies.push(
          jest.spyOn(planProto, 'update').mockImplementation(async function (
            this: unknown,
            ...args: unknown[]
          ) {
            if (armed) {
              armed = false;
              await pool.query(
                `UPDATE "${schema}".subscription_plans SET price = $2 WHERE id = $1`,
                [planAt(2), String(newPrice)],
              );
            }
            return orig.apply(this, args);
          }),
        );
      }

      try {
        await asCaller(caller, opts.as ?? {}, () =>
          opts.fail?.kind === 'refuseTable'
            ? withRefusedPgWrites(pool, schema, opts.fail.table, null, () =>
                replay(name, req),
              )
            : replay(name, req),
        );
      } finally {
        for (const spy of spies) spy.mockRestore();
        jest.useRealTimers();
      }
    });
  },
);
