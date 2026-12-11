import path from 'node:path';

import {
  Injectable,
  Module,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import { map } from 'rxjs';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import {
  seedPgMissingOrderActivation,
  seedPgMissingOrderClaim,
  seedPgMissingOrderConversion,
  seedPgMissingOrderDeeplink,
  seedPgMissingOrderFeeRate,
  seedPgMissingOrderMember,
  seedPgMissingOrderOffer,
  seedPgMissingOrderTap,
} from '../admin-f5-missing-orders-pg.helpers';
import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  pgAdminRecordedHttp,
  withRefusedPgWrites,
} from '../admin-f5-pg-recording-kit';
import { MissingOrderPartnerTracer } from './missing-order-partner-tracer.service';
import { MissingOrdersController } from './missing-orders.controller';
import { MissingOrdersPort } from './missing-orders.port';
import { PostgresMissingOrdersAdapter } from './missing-orders.postgres.adapter';
import { MissingOrdersService } from './missing-orders.service';

@Injectable()
class SortedStatusKeys implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(
      map((body: unknown) => {
        const stats = body as { byStatus?: Record<string, number> } | null;
        if (!stats || typeof stats !== 'object' || !stats.byStatus) return body;
        return {
          ...stats,
          byStatus: Object.fromEntries(
            Object.entries(stats.byStatus).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          ),
        };
      }),
    );
  }
}

@Module({
  imports: [AdminScopeModule, AdminGuardAccountsModule],
  controllers: [MissingOrdersController],
  providers: [
    MissingOrdersService,
    {
      provide: MissingOrdersPort,
      useFactory: (pool: Pool) => new PostgresMissingOrdersAdapter(pool),
      inject: [POSTGRES_POOL],
    },
    TRANSACTION_PORT_PROVIDER,
    MissingOrderPartnerTracer,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: APP_INTERCEPTOR, useClass: SortedStatusKeys },
  ],
})
class MissingOrdersPgRecordedModule {}

const ROUTE = '/admin/missing-orders';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const at = (iso: string) => new Date(iso);

const idOf = (kind: number, n: number) =>
  new Types.ObjectId(`66a5${kind}000000000000${String(n).padStart(7, '0')}`);
const member = (n: number) => idOf(1, n);
const programme = (n: number) => idOf(2, n);
const claimId = (n: number) => idOf(3, n);

const caller: Record<string, unknown> = structuredClone(RECORDED_HQ_ADMIN);
const resetCaller = () => {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
};
const thaiAdmin = { scope: { kind: 'country', countryCodes: ['TH'] } };
const noCountries = { scope: { kind: 'country', countryCodes: [] } };
const viewer = { role: 'viewer' };
const caseWorker = { role: 'regional-ops', permissions: ['brands:manage'] };
const caseWorkerWithout = { role: 'regional-ops', permissions: ['fee:manage'] };

const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });
const submit = (n: number | string): RecordedRequest => ({
  method: 'PUT',
  path: `${ROUTE}/${typeof n === 'number' ? claimId(n) : n}/submit`,
});
const note = (n: number | string, text: unknown): RecordedRequest => ({
  method: 'POST',
  path: `${ROUTE}/${typeof n === 'number' ? claimId(n) : n}/notes`,
  body: { text },
});
const list = (query: string) => get(`${ROUTE}?${query}`);

const P = {
  alpha: programme(1),
  alphaKol: programme(2),
  bravo: programme(3),
  charlie: programme(4),
  delta: programme(5),
  legacy: programme(6),
  nameless: programme(7),
  bare: programme(8),
};
const BRAND_ALPHA = idOf(4, 1);
const BRAND_BRAVO = idOf(4, 2);

const PROGRAMMES = [
  {
    _id: P.alpha,
    source: 'involve',
    offer_id: 6101,
    offer_name: 'Alpha Synthetic Shop TH - CPS',
    brand_id: BRAND_ALPHA,
    max_cap: 300,
  },
  {
    _id: P.alphaKol,
    source: 'involve',
    offer_id: 6102,
    offer_name: 'Alpha Synthetic Shop TH (KOL) - CPS',
    brand_id: BRAND_ALPHA,
  },
  {
    _id: P.bravo,
    source: 'involve',
    offer_id: 6103,
    offer_name: 'Bravo Synthetic Mall TH - CPS',
    brand_id: BRAND_BRAVO,
  },
  {
    _id: P.charlie,
    source: 'optimise',
    offer_id: 6104,
    offer_name: 'Charlie Synthetic Store',
    affiliate_network_id: 'optimise',
  },
  {
    _id: P.delta,
    source: 'manual',
    offer_id: 6105,
    provider_offer_id: 99105,
    offer_name: 'Delta Synthetic Manual',
  },
  {
    _id: P.legacy,
    offer_id: 6106,
    offer_name_display: 'Alpha Synthetic Shop Legacy',
    brand_id: BRAND_ALPHA,
  },
  { _id: P.nameless, source: 'involve', offer_id: 6107, brand_id: BRAND_ALPHA },
  { _id: P.bare, source: 'involve', offer_name: 'Echo Synthetic Bare' },
].map((row) => ({ ...row, createdAt: at('2026-10-01T00:00:00.000Z') }));

const seededUser = (n: number, extra: Record<string, unknown>) => ({
  _id: member(n),
  id_firebase: `synthetic-firebase-${n}`,
  email: `synthetic-${n}@example.invalid`,
  ...extra,
});
const USERS = [
  seededUser(1, { market: 'TH' }),
  seededUser(2, { market: 'TH' }),
  seededUser(3, { market: 'VN' }),
  seededUser(4, {}),
];

const claim = (n: number, over: Record<string, unknown>) => ({
  _id: claimId(n),
  user_id: member(1),
  offer_id: P.alpha,
  customer_snapshot: {
    name: `Synthetic Member ${n}`,
    email: `synthetic-${n}@example.invalid`,
    phone: '0000000000',
  },
  offer_snapshot: {
    source: 'involve',
    provider_offer_id: 6101,
    name: 'Alpha Synthetic Shop',
  },
  order_id: `ORD-10${String(n).padStart(2, '0')}`,
  purchase_date: at('2026-11-01T00:00:00.000Z'),
  order_amount: 1000 + n,
  currency: 'THB',
  remarks: `Synthetic remark ${n}`,
  evidence_refs: [],
  notes: [],
  status: 'pending',
  schema_version: 2,
  createdAt: at('2026-11-01T00:00:00.000Z'),
  updatedAt: at('2026-11-01T00:00:00.000Z'),
  ...over,
});

const CLAIMS: Array<Record<string, unknown>> = [
  claim(1, { createdAt: at('2026-11-10T01:00:00.000Z') }),
  claim(2, {
    user_id: member(2),
    offer_id: P.charlie,
    offer_snapshot: {
      source: 'optimise',
      provider_offer_id: 6104,
      name: 'Charlie Synthetic Store',
    },
    createdAt: at('2026-11-09T01:00:00.000Z'),
  }),
  claim(3, {
    status: 'under_review',
    partner_submitted_at: at('2026-11-12T00:00:00.000Z'),
    partner_submitted_by: 'admin-seed',
    partner_submitted_by_name: 'Synthetic Admin',
    partner_submitted_to: 'Involve Asia',
    notes: [
      {
        admin_id: 'admin-seed',
        admin_name: 'Synthetic Admin',
        text: 'Sent to the partner',
        created_at: at('2026-11-12T00:00:00.000Z'),
      },
      { text: 'Legacy note', createdAt: at('2026-11-12T01:00:00.000Z') },
      {},
    ],
    createdAt: at('2026-11-08T01:00:00.000Z'),
  }),
  claim(4, {
    user_id: member(2),
    offer_id: P.bravo,
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 6103,
      name: 'Bravo Synthetic Mall',
    },
    status: 'under_review',
    partner_submitted_at: at('2026-10-05T00:00:00.000Z'),
    partner_submitted_by_name: 'Synthetic Admin',
    createdAt: at('2026-10-04T01:00:00.000Z'),
  }),
  claim(5, {
    status: 'investigating',
    partner_submitted_at: at('2026-10-10T00:00:00.000Z'),
    createdAt: at('2026-10-09T01:00:00.000Z'),
  }),
  claim(6, {
    status: 'approved',
    resolved_at: at('2026-11-13T00:00:00.000Z'),
    resolution_note: 'Approved by the partner',
    createdAt: at('2026-10-20T01:00:00.000Z'),
  }),
  claim(7, {
    user_id: member(2),
    offer_id: P.bravo,
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 6103,
      name: 'Bravo Synthetic Mall',
    },
    status: 'approved',
    resolved_at: at('2026-11-11T00:00:00.000Z'),
    createdAt: at('2026-10-21T01:00:00.000Z'),
  }),
  claim(8, {
    status: 'rejected',
    resolved_at: at('2026-11-12T00:00:00.000Z'),
    rejection_reason: 'Not eligible',
    createdAt: at('2026-10-22T01:00:00.000Z'),
  }),
  claim(9, {
    user_id: member(3),
    offer_id: P.legacy,
    createdAt: at('2026-11-07T01:00:00.000Z'),
  }),
  claim(10, {
    user_id: member(4),
    offer_snapshot: { source: 'involve', provider_offer_id: 6101, name: '' },
    customer_snapshot: { name: null, email: null, phone: null },
    createdAt: at('2026-11-06T01:00:00.000Z'),
  }),
  claim(11, {
    user_id: member(9),
    offer_id: P.nameless,
    offer_snapshot: { source: 'involve', provider_offer_id: 6107, name: '' },
    createdAt: at('2026-11-05T01:00:00.000Z'),
  }),
  claim(12, {
    purchase_date: at('2026-08-25T00:00:00.000Z'),
    createdAt: at('2026-11-04T01:00:00.000Z'),
  }),
  claim(13, {
    user_id: member(2),
    status: 'under_review',
    partner_submitted_at: at('2026-11-01T00:00:00.000Z'),
    partner_record_status: 'approved',
    partner_record_conversion_ids: ['conv-1013'],
    partner_record_linked_at: at('2026-11-05T00:00:00.000Z'),
    createdAt: at('2026-10-30T01:00:00.000Z'),
  }),
  claim(14, { createdAt: at('2026-10-31T01:00:00.000Z') }),
  {
    _id: claimId(15),
    user_id: String(member(1)),
    offer_snapshot: { source: 'involve', provider_offer_id: 6101, name: '' },
    orderId: 'ORD-1015',
    purchaseDate: '2026-11-01T00:00:00.000Z',
    amount: 1015,
    attachments: ['https://example.invalid/proof-1015.png'],
    note: 'Synthetic legacy note',
    assigned_to: 'admin-legacy',
    resolved_by: 'admin-legacy',
    notes: 'not a list',
    status: 'pending',
    created_at: at('2026-10-15T01:00:00.000Z'),
  },
  {
    _id: claimId(16),
    status: 'pending',
    purchase_date: 'not a date',
    createdAt: at('2026-11-02T01:00:00.000Z'),
  },
  claim(17, {
    user_id: { _id: member(2) },
    offer_id: P.bare,
    purchase_date: undefined,
    status: 'open',
    evidence_refs: 'not a list',
    partner_record_status: 'pending',
    partner_record_conversion_ids: 'not a list',
    createdAt: at('2026-11-03T01:00:00.000Z'),
  }),
  claim(18, {
    offer_id: P.delta,
    offer_snapshot: {
      source: 'manual',
      provider_offer_id: 99105,
      name: 'Delta Synthetic Manual',
    },
    createdAt: at('2026-11-02T10:00:00.000Z'),
  }),
];

const conversion = (
  n: number,
  orderId: string,
  over: Record<string, unknown>,
) => ({
  _id: idOf(5, n),
  user_id: member(1),
  catalog_offer_id: 6101,
  merchant_id: 100,
  offer_name: 'Alpha Synthetic Shop TH - CPS',
  adv_sub2: orderId,
  conversion_id: 7000 + n,
  conversion_status: 'approved',
  datetime_conversion: at('2026-11-02T00:00:00.000Z'),
  currency: 'THB',
  payout: 100,
  ...over,
});
const CONVERSIONS = [
  conversion(6, 'ORD-1006', {}),
  conversion(16, 'ORD-1006', {
    payout: 50,
    terms_fee_percent: 10,
    terms_max_cap: 500,
    raw: { status: 'approved' },
    datetime_conversion: '2026-11-03T00:00:00.000Z',
  }),
  conversion(18, 'ORD-1006', {
    conversion_status: 'pending',
    payout: 80,
    currency: 'USD',
    datetime_conversion: at('2026-11-05T00:00:00.000Z'),
    flagged: true,
    lifecycle_occurred_at: '2026-11-06T00:00:00.000Z',
  }),
  conversion(19, 'ORD-1006', {
    conversion_status: 'declined',
    payout: undefined,
    conversion_id: undefined,
    offer_name: undefined,
    currency: undefined,
    datetime_conversion: 'not a date',
    lifecycle_occurred_at: 1789000000000,
  }),
  conversion(20, 'ORD-1006', {
    payout: 40,
    terms_fee_percent: 10,
    terms_max_cap: 0,
    datetime_conversion: undefined,
    catalog_offer_id: undefined,
    lifecycle_occurred_at: { not: 'a date' },
  }),
  conversion(21, 'ORD-1006', {
    catalog_offer_id: 6199,
    lifecycle_occurred_at: 'garbage',
  }),
  conversion(22, 'ORD-1006', {
    offer_name: 'referral_bonus_conversion',
    payout: 25,
    catalog_offer_id: undefined,
  }),
  conversion(7, 'ORD-1007', {
    user_id: member(2),
    catalog_offer_id: 6103,
    merchant_id: 101,
    conversion_status: 'paid',
    payout: 200,
    locked_cashback: 150,
    updatedAt: at('2026-11-12T00:00:00.000Z'),
  }),
  conversion(17, 'ORD-1007', {
    user_id: member(2),
    merchant_id: 101,
    catalog_offer_source: 'manual',
    catalog_offer_id: 6105,
    catalog_max_cap: 40,
    payout: 60,
    conversion_status: 'pending',
  }),
  conversion(27, 'ORD-1007', {
    user_id: member(2),
    merchant_id: 101,
    catalog_offer_source: 'manual',
    catalog_offer_id: 6105,
    payout: 30,
    conversion_status: 'pending',
  }),
  conversion(14, 'ORD-1014', {
    conversion_status: 'pending',
    catalog_offer_id: 6103,
  }),
  conversion(26, 'ORD-1006', { user_id: member(2) }),
];

const FEE = { _id: idOf(4, 90), system: 10, max_cap: 1000 };

const link = (n: number, over: Record<string, unknown>) => ({
  _id: idOf(6, n),
  user_id: member(1),
  merchant_id: n,
  deeplink: `https://example.invalid/t/${n}`,
  source: 'involve',
  createdAt: at('2026-10-01T00:00:00.000Z'),
  updatedAt: at('2026-10-01T00:00:00.000Z'),
  ...over,
});
const DEEPLINKS = [
  link(1, { offer_id: 6102, click_date: [at('2026-10-29T10:00:00.000Z')] }),
  link(2, { offer_id: 6103, click_date: [at('2026-10-30T10:00:00.000Z')] }),
  link(3, {
    offer_id: 6101,
    source: undefined,
    createdAt: at('2026-10-30T00:00:00.000Z'),
  }),
  link(4, { offer_id: 6101, click_date: [at('2026-08-01T10:00:00.000Z')] }),
  link(5, {
    user_id: member(2),
    offer_id: 6104,
    source: 'optimise',
    click_date: [at('2026-10-31T10:00:00.000Z')],
  }),
  link(6, {
    offer_id: 6101,
    source: 'involve_xtra_click',
    click_date: [at('2026-10-31T11:00:00.000Z')],
  }),
  link(7, {
    offer_id: undefined,
    click_date: [at('2026-10-31T12:00:00.000Z')],
  }),
  link(8, {
    offer_id: 6101,
    click_date: [at('2026-08-01T10:00:00.000Z')],
    createdAt: at('2026-10-30T02:00:00.000Z'),
  }),
  link(9, { offer_id: 6106, click_date: [at('2026-10-31T13:00:00.000Z')] }),
  link(10, { offer_id: 6107, click_date: [at('2026-10-30T15:00:00.000Z')] }),
];

const activation = (n: number, over: Record<string, unknown>) => ({
  _id: idOf(7, n),
  user_id: String(member(1)),
  merchant_id: `synthetic-merchant-${n}`,
  offer_id: 6101,
  network_merchant_id: 100,
  source: 'gototrack',
  deeplink: `https://example.invalid/a/${n}`,
  createdAt: at('2026-10-30T12:00:00.000Z'),
  updatedAt: at('2026-10-30T12:00:00.000Z'),
  ...over,
});
const ACTIVATIONS = [
  activation(1, {}),
  activation(2, {
    offer_id: 7777,
    catalog_offer_id: 6105,
    catalog_offer_source: 'manual',
    createdAt: at('2026-10-31T12:00:00.000Z'),
  }),
  activation(3, { user_id: String(member(2)) }),
  activation(4, {
    offer_id: 6105,
    catalog_offer_source: 'manual',
    createdAt: at('2026-10-31T14:00:00.000Z'),
  }),
  activation(5, { offer_id: undefined, catalog_offer_source: 'manual' }),
];

const tap = (n: number, over: Record<string, unknown>) => ({
  _id: idOf(8, n),
  occurred_at: at('2026-10-30T08:00:00.000Z'),
  flow: 'affiliate_tracking_link',
  partner: 'involve',
  user_id: member(1),
  offer_id: 6101,
  result: 'failure',
  failure_code: 'OFFER_NOT_AVAILABLE',
  ...over,
});
const TAPS = [
  tap(0, {
    occurred_at: at('2026-08-20T00:00:00.000Z'),
    user_id: member(2),
    result: 'success',
    failure_code: undefined,
  }),
  tap(1, { partner: 'involve_asia' }),
  tap(2, {
    offer_id: 6102,
    failure_code: 'SPONSOR_MINT_FAILED',
    occurred_at: at('2026-10-30T09:00:00.000Z'),
  }),
  tap(3, { offer_id: 6103 }),
  tap(4, {
    failure_code: 'not a plain code!',
    occurred_at: at('2026-10-30T10:00:00.000Z'),
  }),
  tap(7, { occurred_at: at('2026-08-22T08:00:00.000Z') }),
  tap(9, {
    failure_code: 'THIRD_CODE',
    occurred_at: at('2026-10-30T12:00:00.000Z'),
  }),
  tap(10, {
    failure_code: 'FOURTH_CODE',
    occurred_at: at('2026-10-30T13:00:00.000Z'),
  }),
  tap(8, { partner: undefined }),
  tap(5, { offer_id: undefined }),
  tap(6, {
    failure_code: undefined,
    occurred_at: at('2026-10-30T11:00:00.000Z'),
  }),
];

const LATE_USERS = [5, 6, 7, 10, 11].map((n) =>
  seededUser(n, { market: 'TH' }),
);
const hoursAfter = (iso: string, hours: number) =>
  new Date(at(iso).getTime() + hours * 60 * 60 * 1000);
const minutesAfter = (iso: string, minutes: number) =>
  new Date(at(iso).getTime() + minutes * 60 * 1000);
const sentClaim = (n: number, over: Record<string, unknown>) =>
  claim(n, {
    user_id: member(7),
    status: 'under_review',
    createdAt: at('2026-10-01T01:00:00.000Z'),
    ...over,
  });
const settledClaim = (n: number, over: Record<string, unknown>) =>
  claim(n, {
    user_id: member(7),
    createdAt: at('2026-10-25T01:00:00.000Z'),
    ...over,
  });

const LATE_CLAIMS = [
  claim(19, { user_id: member(5), createdAt: at('2026-11-14T01:00:00.000Z') }),
  claim(20, { user_id: member(5), createdAt: at('2026-11-14T02:00:00.000Z') }),
  claim(21, { user_id: member(6), createdAt: at('2026-11-13T04:00:00.000Z') }),
  claim(22, {
    user_id: member(6),
    order_id: 'TRIPBK-1022',
    createdAt: at('2026-11-13T03:00:00.000Z'),
  }),
  claim(23, {
    user_id: member(6),
    order_id: 'TRIPBK-1023',
    createdAt: at('2026-11-13T02:00:00.000Z'),
  }),
  claim(24, {
    user_id: member(6),
    order_id: 'TRIPBK-1024',
    createdAt: at('2026-11-13T01:00:00.000Z'),
  }),
  sentClaim(25, {
    partner_submitted_at: at('2026-10-10T05:00:00.000Z'),
    partner_record_status: 'approved',
    partner_record_conversion_ids: ['conv-1025'],
    partner_record_linked_at: at('2026-11-05T00:00:00.000Z'),
  }),
  sentClaim(26, { partner_submitted_at: at('2026-10-15T18:00:00.000Z') }),
  sentClaim(27, { partner_submitted_at: at('2026-10-17T05:00:00.000Z') }),
  sentClaim(29, { partner_submitted_at: at('2026-10-13T05:00:00.000Z') }),
  sentClaim(28, { partner_submitted_at: at('2026-10-13T05:00:00.000Z') }),
  settledClaim(30, {
    status: 'approved',
    resolved_at: at('2026-11-09T05:00:00.000Z'),
    resolution_note: 'Approved by the partner',
  }),
  settledClaim(31, {
    status: 'approved',
    resolved_at: at('2026-11-08T00:00:00.000Z'),
    resolution_note: 'Approved by the partner',
  }),
  settledClaim(32, {
    status: 'rejected',
    resolved_at: at('2026-11-09T05:00:00.000Z'),
    rejection_reason: 'Not eligible',
  }),
  settledClaim(33, {
    status: 'rejected',
    resolved_at: at('2026-11-08T00:00:00.000Z'),
    rejection_reason: 'Not eligible',
  }),
  claim(34, {
    user_id: member(10),
    order_id: 'ORD-F-034',
    createdAt: at('2026-11-12T02:00:00.000Z'),
  }),
  claim(35, {
    user_id: member(11),
    order_id: 'ORD-F-035',
    createdAt: at('2026-11-12T01:00:00.000Z'),
  }),
];

const LATE_CONVERSIONS = [
  ...Array.from({ length: 11 }, (_, i) =>
    conversion(100 + i, 'ORD-1019', {
      user_id: member(5),
      datetime_conversion: hoursAfter('2026-11-02T00:00:00.000Z', i),
    }),
  ),
  ...Array.from({ length: 20 }, (_, i) =>
    conversion(200 + i, 'OTHER-2001', {
      user_id: member(5),
      adv_sub3: 'ORD-1020',
      datetime_conversion: hoursAfter('2026-11-05T00:00:00.000Z', i),
    }),
  ),
  conversion(220, 'ORD-1020', {
    user_id: member(5),
    datetime_conversion: at('2026-11-01T00:00:00.000Z'),
  }),
  conversion(300, 'Synthetic product', {
    user_id: member(6),
    offer_name: 'Shopee Synthetic TH - CPS',
    adv_sub1: 'CHECKOUT-1021|ORD-1021',
  }),
  conversion(301, 'FlightInternate', {
    user_id: member(6),
    offer_name: 'Trip.com Synthetic - CPS',
    adv_sub3: 'TRIPBK-1022',
  }),
  conversion(302, 'HotelInternate', {
    user_id: member(6),
    offer_name: 'Trip.com Synthetic - CPS',
    adv_sub4: 'TRIPBK-1023',
  }),
  conversion(303, 'Activity', {
    user_id: member(6),
    offer_name: 'Trip.com Synthetic - CPS',
    adv_sub5: 'TRIPBK-1024',
  }),
];

const LATE_TAPS = [
  ...Array.from({ length: 201 }, (_, i) =>
    tap(100 + i, {
      user_id: member(10),
      occurred_at: minutesAfter('2026-10-31T00:00:00.000Z', i),
      failure_code: i === 0 ? 'OLDEST_CODE' : 'BURST_CODE',
    }),
  ),
  tap(400, {
    user_id: member(11),
    occurred_at: at('2026-10-31T01:00:00.000Z'),
    failure_code: 'CODE_A',
  }),
  tap(401, {
    user_id: member(11),
    occurred_at: at('2026-10-31T01:10:00.000Z'),
    failure_code: 'CODE_B',
  }),
  tap(402, {
    user_id: member(11),
    occurred_at: at('2026-10-31T01:20:00.000Z'),
    failure_code: 'CODE_A',
  }),
  tap(403, {
    user_id: member(11),
    occurred_at: at('2026-10-31T02:00:00.000Z'),
    result: 'success',
    failure_code: undefined,
  }),
];

const LATE_CLAIM_AT_THE_CAP = claim(36, {
  user_id: member(5),
  createdAt: at('2026-11-14T03:00:00.000Z'),
});
const LATE_CONVERSIONS_AT_THE_CAP = [
  ...Array.from({ length: 19 }, (_, i) =>
    conversion(230 + i, 'OTHER-2002', {
      user_id: member(5),
      adv_sub3: 'ORD-1036',
      datetime_conversion: hoursAfter('2026-11-05T00:00:00.000Z', i),
    }),
  ),
  conversion(320, 'ORD-1036', {
    user_id: member(5),
    datetime_conversion: at('2026-11-01T00:00:00.000Z'),
  }),
];

describePgAdminF5Recorded(
  'admin missing-orders, PG19 recorded parity (#6402 Part 29)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let clockStep = 0;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    const failAdapter = async (
      method: keyof PostgresMissingOrdersAdapter,
      go: () => Promise<void>,
    ) => {
      const proto = PostgresMissingOrdersAdapter.prototype as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const spy = jest
        .spyOn(proto, method)
        .mockRejectedValue(new Error('pg down'));
      try {
        await go();
      } finally {
        spy.mockRestore();
      }
    };

    const afterClaimRead = async (
      rival: () => Promise<unknown>,
      go: () => Promise<void>,
    ) => {
      const orig = PostgresMissingOrdersAdapter.prototype.findClaim;
      const spy = jest
        .spyOn(PostgresMissingOrdersAdapter.prototype, 'findClaim')
        .mockImplementationOnce(async function (
          this: PostgresMissingOrdersAdapter,
          id: string,
        ) {
          const out = await orig.call(this, id);
          await rival();
          return out;
        });
      try {
        await go();
      } finally {
        spy.mockRestore();
      }
    };

    beforeAll(async () => {
      const booted = await bootPgAdminApp({
        modules: [MissingOrdersPgRecordedModule],
        guards: [AuthAdminGuard, RateLimitGuard, WebMcpBudgetGuard],
        user: caller,
        schema,
      });
      closeApp = booted.close;
      pool = booted.pool;
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      const runner = pgAdminRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(
          __dirname,
          '../../test-support/recorded/admin-missing-orders',
        ),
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
            'admin-missing-orders',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(() => {
      clockStep += 1;
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 5, 9]);
      objectId.index = 0;
    });

    afterEach(() => {
      resetCaller();
    });

    const step = (
      name: string,
      req: RecordedRequest,
      as: Record<string, unknown> = {},
    ) =>
      it(name, async () => {
        Object.assign(caller, as);
        await replay(name, req);
      });

    step('01-stats-no-claims', get(`${ROUTE}/stats`));

    it('seeds the members, programmes, claims and tracked orders', async () => {
      for (const row of USERS)
        await seedPgMissingOrderMember(pool, schema, row);
      for (const row of PROGRAMMES)
        await seedPgMissingOrderOffer(pool, schema, row);
      for (const row of CLAIMS)
        await seedPgMissingOrderClaim(pool, schema, row);
      for (const row of CONVERSIONS)
        await seedPgMissingOrderConversion(pool, schema, row);
    });

    step('02-list-before-fee-and-taps', list('limit=100'));

    it('03-list-tap-log-read-fails', async () => {
      await failAdapter('findOldestTap', () =>
        replay('03-list-tap-log-read-fails', list('search=ORD-1001')),
      );
    });

    it('seeds the fee rate and what the tracer reads', async () => {
      await seedPgMissingOrderFeeRate(pool, schema, FEE);
      for (const row of DEEPLINKS)
        await seedPgMissingOrderDeeplink(pool, schema, row);
      for (const row of ACTIVATIONS)
        await seedPgMissingOrderActivation(pool, schema, row);
      for (const row of TAPS) await seedPgMissingOrderTap(pool, schema, row);
    });

    step('04-stats-all-claims', get(`${ROUTE}/stats`));
    step('05-stats-thai-admin', get(`${ROUTE}/stats`), thaiAdmin);
    step(
      '06-stats-admin-without-countries',
      get(`${ROUTE}/stats`),
      noCountries,
    );

    it('07-stats-programme-read-fails', async () => {
      await failAdapter('findCashbackOffers', () =>
        replay('07-stats-programme-read-fails', get(`${ROUTE}/stats`)),
      );
    });

    it('08-stats-fee-read-fails', async () => {
      await failAdapter('findLiveFee', () =>
        replay('08-stats-fee-read-fails', get(`${ROUTE}/stats`)),
      );
    });

    step('09-list-default-page', list('limit=100'));
    step('10-list-second-page-of-three', list('page=2&limit=3'));
    step('11-list-page-text-refused', list('page=abc'));
    step('12-list-status-new', list('status=pending'));
    step('13-list-status-comma-list', list('status=pending,under_review'));
    step('14-list-status-unknown', list('status=lost'));
    step('15-list-one-member', list(`userId=${member(2)}`));
    step('16-list-member-id-malformed', list('userId=not-an-id'));
    step(
      '17-list-member-outside-markets',
      list(`userId=${member(3)}`),
      thaiAdmin,
    );
    step('18-list-search-name-or-email', list('search=MEMBER%204'));
    step('19-list-search-member-id', list(`search=${member(2)}`));
    step('20-list-search-over-120', list(`search=${'x'.repeat(121)}`));
    step('21-list-from-date', list('from=2026-11-06'));
    step('22-list-to-date-whole-day', list('to=2026-11-07'));
    step('23-list-week-date-refused', list('from=2026-W46-4'));
    step('24-list-to-week-date-refused', list('to=2026-W46-4'));
    step('25-list-one-programme', list(`offerId=${P.charlie}`));
    step('26-list-programme-id-malformed', list('offerId=not-an-id'));
    step('27-list-partner-optimise', list('partner=optimise'));
    step('28-list-partner-unknown', list('partner=other'));
    step('29-list-stage-to-send', list('stage=to_send'));
    step('30-list-stage-submitted', list('stage=submitted'));
    step('31-list-stage-approved', list('stage=approved'));
    step('32-list-stage-paid', list('stage=paid'));
    step('33-list-stage-rejected', list('stage=rejected'));
    step('34-list-stage-no-answer', list('stage=no_answer'));
    step('35-list-stage-unknown', list('stage=late'));
    step(
      '36-list-stage-and-status-apart',
      list('stage=approved&status=pending'),
    );
    step('37-list-thai-admin', list('limit=100'), thaiAdmin);
    step('38-list-admin-without-countries', list('limit=100'), noCountries);
    step(
      '39-list-one-member-without-countries',
      list(`userId=${member(1)}`),
      noCountries,
    );

    it('40-list-access-log-refused', async () => {
      await withRefusedPgWrites(
        pool,
        schema,
        'admin_activity_events',
        null,
        () => replay('40-list-access-log-refused', list('search=ORD-1001')),
      );
    });
    it('41-list-claim-read-fails', async () => {
      await failAdapter('listClaimsPage', () =>
        replay('41-list-claim-read-fails', list('search=ORD-1001')),
      );
    });
    it('42-list-claim-count-fails', async () => {
      await failAdapter('countClaims', () =>
        replay('42-list-claim-count-fails', list('search=ORD-1001')),
      );
    });
    it('43-list-name-read-fails', async () => {
      await failAdapter('findOfferNames', () =>
        replay('43-list-name-read-fails', list(`userId=${member(4)}`)),
      );
    });
    it('44-list-link-read-fails', async () => {
      await failAdapter('findMemberLinkTaps', () =>
        replay('44-list-link-read-fails', list('search=ORD-1001')),
      );
    });
    it('45-list-failed-tap-read-fails', async () => {
      await failAdapter('findMemberFailedTaps', () =>
        replay('45-list-failed-tap-read-fails', list(`userId=${member(2)}`)),
      );
    });
    it('46-list-tracked-order-read-fails', async () => {
      await failAdapter('findTrackedConversions', () =>
        replay('46-list-tracked-order-read-fails', list('search=ORD-1006')),
      );
    });

    step('47-detail-with-taps', get(`${ROUTE}/${claimId(1)}`));
    step('48-detail-paid-order', get(`${ROUTE}/${claimId(7)}`));
    step('49-detail-unknown-claim', get(`${ROUTE}/${idOf(3, 999)}`));
    step('50-detail-id-malformed', get(`${ROUTE}/not-an-id`));
    step('51-detail-outside-markets', get(`${ROUTE}/${claimId(9)}`), thaiAdmin);
    step('52-detail-member-gone', get(`${ROUTE}/${claimId(11)}`), thaiAdmin);

    it('53-detail-access-log-refused', async () => {
      await withRefusedPgWrites(
        pool,
        schema,
        'admin_activity_events',
        null,
        () =>
          replay('53-detail-access-log-refused', get(`${ROUTE}/${claimId(3)}`)),
      );
    });
    it('54-detail-claim-read-fails', async () => {
      await failAdapter('findClaim', () =>
        replay('54-detail-claim-read-fails', get(`${ROUTE}/${claimId(3)}`)),
      );
    });

    step('55-submit-new-claim', submit(1));
    step('56-submit-claim-already-sent', submit(3));
    step('57-submit-unknown-claim', submit(idOf(3, 999).toHexString()));
    step('58-submit-id-malformed', submit('not-an-id'));
    step('59-submit-order-already-tracked', submit(14));
    step('60-submit-outside-markets', submit(9), thaiAdmin);
    step('61-submit-viewer-refused', submit(2), viewer);
    step('62-submit-role-without-permission', submit(2), caseWorkerWithout);
    step('63-submit-role-with-permission', submit(2), caseWorker);

    it('64-submit-sent-by-another-first', async () => {
      await afterClaimRead(
        () =>
          pool.query(
            `UPDATE "${schema}".mission_orders SET status = 'under_review' WHERE id = $1`,
            [claimId(15).toHexString()],
          ),
        () => replay('64-submit-sent-by-another-first', submit(15)),
      );
    });
    it('65-submit-activity-refused', async () => {
      await withRefusedPgWrites(
        pool,
        schema,
        'admin_activity_events',
        null,
        () => replay('65-submit-activity-refused', submit(12)),
      );
    });
    it('66-submit-claim-write-refused', async () => {
      await withRefusedPgWrites(pool, schema, 'mission_orders', null, () =>
        replay('66-submit-claim-write-refused', submit(12)),
      );
    });

    step('67-submit-claim-without-owner', submit(16));

    it('68-submit-claim-read-fails', async () => {
      await failAdapter('findClaim', () =>
        replay('68-submit-claim-read-fails', submit(12)),
      );
    });

    step('69-note-added', note(1, ' Called the partner '));
    step('70-note-blank-text', note(16, ''));
    step('71-note-unknown-claim', note(idOf(3, 999).toHexString(), 'x'));
    step('72-note-id-malformed', note('not-an-id', 'x'));
    step('73-note-claim-without-member', note(16, 'x'), thaiAdmin);
    step('74-note-viewer-refused', note(3, 'x'), viewer);

    it('75-note-claim-deleted-meanwhile', async () => {
      try {
        await afterClaimRead(
          () =>
            pool.query(`DELETE FROM "${schema}".mission_orders WHERE id = $1`, [
              claimId(11).toHexString(),
            ]),
          () => replay('75-note-claim-deleted-meanwhile', note(11, 'x')),
        );
      } finally {
        await seedPgMissingOrderClaim(pool, schema, CLAIMS[10]);
      }
    });
    it('76-note-activity-refused', async () => {
      await withRefusedPgWrites(
        pool,
        schema,
        'admin_activity_events',
        null,
        () => replay('76-note-activity-refused', note(12, 'x')),
      );
    });
    it('77-note-claim-write-refused', async () => {
      await withRefusedPgWrites(pool, schema, 'mission_orders', null, () =>
        replay('77-note-claim-write-refused', note(12, 'x')),
      );
    });
    it('78-note-claim-read-fails', async () => {
      await failAdapter('findClaim', () =>
        replay('78-note-claim-read-fails', note(12, 'x')),
      );
    });

    step(
      '79-list-partner-involve',
      list(`partner=involve&userId=${member(2)}`),
    );
    step('80-list-partner-manual', list('partner=manual'));
    step('81-list-partner-accesstrade', list('partner=accesstrade'));
    step('82-list-partner-impact', list('partner=impact'));
    step('83-submit-support-role', submit(18), { role: 'support' });

    step(
      '84-list-limit-101-reads-as-100',
      list(`limit=101&userId=${member(3)}`),
    );
    step('85-list-limit-0-reads-as-20', list(`limit=0&userId=${member(3)}`));
    step(
      '86-list-limit-minus-5-reads-as-1',
      list(`limit=-5&userId=${member(2)}`),
    );
    step(
      '87-list-page-0-reads-as-1',
      list(`page=0&limit=2&userId=${member(2)}`),
    );
    step(
      '88-list-page-minus-3-reads-as-1',
      list(`page=-3&limit=2&userId=${member(2)}`),
    );
    step('89-list-search-email-only', list('search=synthetic-8%40example'));
    step('90-list-search-programme-name-only', list('search=Charlie'));

    it('seeds the claims, orders and taps the last steps read', async () => {
      for (const row of LATE_USERS)
        await seedPgMissingOrderMember(pool, schema, row);
      for (const row of LATE_CLAIMS)
        await seedPgMissingOrderClaim(pool, schema, row);
      for (const row of LATE_CONVERSIONS)
        await seedPgMissingOrderConversion(pool, schema, row);
      for (const row of LATE_TAPS)
        await seedPgMissingOrderTap(pool, schema, row);
    });

    step('91-detail-11-lines-shows-10', get(`${ROUTE}/${claimId(19)}`));
    step('92-detail-line-past-read-cap', get(`${ROUTE}/${claimId(20)}`));
    step('93-list-order-in-each-adv-sub', list(`userId=${member(6)}`));
    step('94-list-stage-no-answer-edges', list('stage=no_answer'));
    step('95-stats-week-and-no-answer-edges', get(`${ROUTE}/stats`));
    step('96-list-failed-taps-cap-and-success', list('search=ORD-F-'));

    it('seeds the order whose line is the last one read', async () => {
      await seedPgMissingOrderClaim(pool, schema, LATE_CLAIM_AT_THE_CAP);
      for (const row of LATE_CONVERSIONS_AT_THE_CAP) {
        await seedPgMissingOrderConversion(pool, schema, row);
      }
    });
    step('97-detail-line-at-read-cap', get(`${ROUTE}/${claimId(36)}`));
  },
);
