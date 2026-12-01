import { inspect } from 'node:util';

import {
  Injectable,
  Module,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { map } from 'rxjs';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  MISSION_ORDER_COLLECTION,
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';
import {
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MissingOrderPartnerTracer } from './missing-order-partner-tracer.service';
import { MISSING_ORDERS_PORT_PROVIDER } from './missing-orders.mongo.adapter';
import { MissingOrdersController } from './missing-orders.controller';
import { MissingOrdersService } from './missing-orders.service';

/**
 * #6402 Part 29: what the five admin missing-order routes answer, which rows
 * the two writes change and which driver commands every route sends, recorded
 * on the code BEFORE the folder moves behind the data-access layer (Parts 33
 * and 34).
 *
 * The folder has no module of its own (`admin.module.ts` lists its controller
 * and services). `MissingOrdersRecordedModule` below provides EVERY dependency
 * production provides, because `MissingOrdersService` takes the user model,
 * the tracer, the conversion model, the activity service and the fee model as
 * `@Optional()`: leave one out and the module still boots while a branch
 * silently disappears (no activity service answers every write with 503, no
 * tracer leaves every claim without partner tracking). The first steps show
 * each is wired: partner tracking and tracked orders in the answers, and the
 * activity row of each write.
 *
 * Only `AuthAdminGuard` and the two limiters are stubbed (their 429 branches
 * live in `auth/`); the real `RolesGuard` runs. Every row is synthetic. The
 * recorded clock is 15 Nov 2026; every window the code builds is in
 * milliseconds, so no step crosses a daylight-saving change.
 *
 * What the order of the steps does, and why:
 *  - the claims, programmes and members go in after the first step, so the
 *    stats of an empty collection are recorded first;
 *  - the fee rate and the tap data go in after two steps that show the list
 *    without them: no live fee (saved terms still price an order) and an
 *    empty tap log, and a read of the tap log that fails. The tracer keeps
 *    the log's first time once it has read one, so those two come first;
 *  - the writes come after the reads;
 *  - the steps from 84 on go in last, and their rows go in right before
 *    them (the "late seeds"): the page-size and page-number clamps, the
 *    tracked-order line caps, and the decoy rows the first 83 steps lack. New
 *    steps always go at the END of the file: the clock is a step's place in
 *    it, and a row added earlier would change every recording after it.
 */
/**
 * MongoDB does not order a `$group`'s output, and the order changed between
 * two server runs on unchanged code, so the stats' `byStatus` keys (built in
 * that order) came back in a different order, and the response's bytes and
 * etag with them. This interceptor, which lives only in this spec's module,
 * puts those keys in name order, so what a recording pins is the counts and
 * everything else byte for byte, and not an order the server never promised.
 */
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
  imports: [
    MongooseModule.forFeature([
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      {
        name: GototrackActivationEvent.name,
        schema: GototrackActivationEventSchema,
      },
      { name: TrackingTap.name, schema: TrackingTapSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [MissingOrdersController],
  providers: [
    MissingOrdersService,
    // #6402 Part 33: the service's two ports, as AdminModule provides them.
    MISSING_ORDERS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    MissingOrderPartnerTracer,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: APP_INTERCEPTOR, useClass: SortedStatusKeys },
  ],
})
class MissingOrdersRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ROUTE = '/admin/missing-orders';
const ACTIVITY = 'admin_activity_events';
const CLAIMS_COLLECTION = MISSION_ORDER_COLLECTION;
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const at = (iso: string) => new Date(iso);

/** A fixed ObjectId: kind 1 members, 2 programmes, 3 claims, 4 misc rows. */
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
/** A custom role id: it passes only through the permission it carries. */
const caseWorker = { role: 'regional-ops', permissions: ['brands:manage'] };
const caseWorkerWithout = { role: 'regional-ops', permissions: ['fee:manage'] };

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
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

// ---- the programmes (first word of the name tells the shops apart) --------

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
    // The same shop's other programme: its taps count for an Alpha claim.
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
    // No brand: the shop is told from the first word of the name.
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
    // A legacy row: no `source` (read as Involve) and only a display name.
    _id: P.legacy,
    offer_id: 6106,
    offer_name_display: 'Alpha Synthetic Shop Legacy',
    brand_id: BRAND_ALPHA,
  },
  {
    // The same shop's programme with no name at all.
    _id: P.nameless,
    source: 'involve',
    offer_id: 6107,
    brand_id: BRAND_ALPHA,
  },
  {
    // A programme that stores no partner offer number.
    _id: P.bare,
    source: 'involve',
    offer_name: 'Echo Synthetic Bare',
  },
].map((row) => ({ ...row, createdAt: at('2026-10-01T00:00:00.000Z') }));

// ---- members --------------------------------------------------------------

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
  // No market: the home market's scope reads it as Thai.
  seededUser(4, {}),
];

// ---- claims ---------------------------------------------------------------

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

const CLAIMS = [
  // 1: New. Its member tapped the shop's other programme in the window.
  claim(1, { createdAt: at('2026-11-10T01:00:00.000Z') }),
  // 2: New, an Optimise claim, with an Optimise tap.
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
  // 3: Submitted three days ago.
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
      // Notes from the old collection: no author, `createdAt`, and one empty.
      { text: 'Legacy note', createdAt: at('2026-11-12T01:00:00.000Z') },
      {},
    ],
    createdAt: at('2026-11-08T01:00:00.000Z'),
  }),
  // 4: Submitted 41 days ago, no partner record: no answer.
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
  // 5: a legacy status that reads as Submitted, 36 days ago: no answer.
  claim(5, {
    status: 'investigating',
    partner_submitted_at: at('2026-10-10T00:00:00.000Z'),
    createdAt: at('2026-10-09T01:00:00.000Z'),
  }),
  // 6: approved by the partner, not paid: two tracked lines.
  claim(6, {
    status: 'approved',
    resolved_at: at('2026-11-13T00:00:00.000Z'),
    resolution_note: 'Approved by the partner',
    createdAt: at('2026-10-20T01:00:00.000Z'),
  }),
  // 7: paid by the partner, resolved four days ago.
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
  // 8: rejected.
  claim(8, {
    status: 'rejected',
    resolved_at: at('2026-11-12T00:00:00.000Z'),
    rejection_reason: 'Not eligible',
    createdAt: at('2026-10-22T01:00:00.000Z'),
  }),
  // 9: a Vietnamese member's claim (out of a Thai admin's markets).
  claim(9, {
    user_id: member(3),
    offer_id: P.legacy,
    createdAt: at('2026-11-07T01:00:00.000Z'),
  }),
  // 10: a member with no market, and no merchant name saved on the claim.
  claim(10, {
    user_id: member(4),
    offer_snapshot: { source: 'involve', provider_offer_id: 6101, name: '' },
    customer_snapshot: { name: null, email: null, phone: null },
    createdAt: at('2026-11-06T01:00:00.000Z'),
  }),
  // 11: the member row is gone, and the programme has no name to fill in.
  claim(11, {
    user_id: member(9),
    offer_id: P.nameless,
    offer_snapshot: { source: 'involve', provider_offer_id: 6107, name: '' },
    createdAt: at('2026-11-05T01:00:00.000Z'),
  }),
  // 12: bought before the tap log starts.
  claim(12, {
    purchase_date: at('2026-08-25T00:00:00.000Z'),
    createdAt: at('2026-11-04T01:00:00.000Z'),
  }),
  // 13: Submitted, and the partner's record is already linked.
  claim(13, {
    user_id: member(2),
    status: 'under_review',
    partner_submitted_at: at('2026-11-01T00:00:00.000Z'),
    partner_record_status: 'approved',
    partner_record_conversion_ids: ['conv-1013'],
    partner_record_linked_at: at('2026-11-05T00:00:00.000Z'),
    createdAt: at('2026-10-30T01:00:00.000Z'),
  }),
  // 14: New, and the order is already tracked as a conversion.
  claim(14, { createdAt: at('2026-10-31T01:00:00.000Z') }),
  // 15: a claim migrated from the old collection: camelCase fields, the
  // member id as text, no programme row, a note that is not a list.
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
  // 16: a claim with almost nothing on it.
  {
    _id: claimId(16),
    status: 'pending',
    purchase_date: 'not a date',
    createdAt: at('2026-11-02T01:00:00.000Z'),
  },
  // 17: a legacy status that reads as New.
  // Its member is an embedded document, its evidence is not a list, its
  // partner record has no conversion list, and its programme has no number.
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
  // 18: a claim on a manual programme, with manual activation receipts.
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

// ---- conversions the claims' orders are tracked as ------------------------

/**
 * The tracked orders. The settlement reads only the fields it selects, and the
 * programme it prices from is named by `catalog_offer_id` (never `offer_id`).
 */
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
  // 6: approved by the partner, not paid. Six lines, so the settlement meets
  // every kind: priced from the programme's cap; priced from saved terms (its
  // date saved as text); a newer open line that is held, in another currency;
  // one the partner declined, with no id, name or payout and a date that is
  // not one; one whose saved cap is off (the live limit applies, or none is
  // known with no fee rate); and a payout GoGoCash made itself, which the fee
  // never touches.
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
  // A programme with no row, and a time that is not one.
  conversion(21, 'ORD-1006', {
    catalog_offer_id: 6199,
    lifecycle_occurred_at: 'garbage',
  }),
  conversion(22, 'ORD-1006', {
    offer_name: 'referral_bonus_conversion',
    payout: 25,
    catalog_offer_id: undefined,
  }),
  // 7: the partner's own word is paid and the cashback is locked; two manual
  // lines beside it, one with a click-time cap and one without.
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
  // 14: tracked, still pending.
  // Priced from a programme that stores no cap.
  conversion(14, 'ORD-1014', {
    conversion_status: 'pending',
    catalog_offer_id: 6103,
  }),
  // A member's other order, with the same number as claim 6's (never read).
  conversion(26, 'ORD-1006', { user_id: member(2) }),
];

// ---- the fee, and what the tracer reads -----------------------------------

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
  // The shop's KOL programme, clicked three days before claim 1's purchase.
  link(1, { offer_id: 6102, click_date: [at('2026-10-29T10:00:00.000Z')] }),
  // Another shop (Bravo): in the window, not the same shop.
  link(2, { offer_id: 6103, click_date: [at('2026-10-30T10:00:00.000Z')] }),
  // No source and no click: created in the window, read as Involve.
  link(3, {
    offer_id: 6101,
    source: undefined,
    createdAt: at('2026-10-30T00:00:00.000Z'),
  }),
  // Before the window.
  link(4, { offer_id: 6101, click_date: [at('2026-08-01T10:00:00.000Z')] }),
  // An Optimise tap for claim 2's member.
  link(5, {
    user_id: member(2),
    offer_id: 6104,
    source: 'optimise',
    click_date: [at('2026-10-31T10:00:00.000Z')],
  }),
  // An Xtra click record, read as Involve.
  link(6, {
    offer_id: 6101,
    source: 'involve_xtra_click',
    click_date: [at('2026-10-31T11:00:00.000Z')],
  }),
  // No offer number: skipped.
  link(7, {
    offer_id: undefined,
    click_date: [at('2026-10-31T12:00:00.000Z')],
  }),
  // Found by its creation time, but its one click is long before the window.
  link(8, {
    offer_id: 6101,
    click_date: [at('2026-08-01T10:00:00.000Z')],
    createdAt: at('2026-10-30T02:00:00.000Z'),
  }),
  // The shop's legacy programme (no source), and its nameless one.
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
  // A manual shop link's receipt: the catalogue offer names the programme.
  activation(2, {
    offer_id: 7777,
    catalog_offer_id: 6105,
    catalog_offer_source: 'manual',
    createdAt: at('2026-10-31T12:00:00.000Z'),
  }),
  // A receipt for another member: never read.
  activation(3, { user_id: String(member(2)) }),
  // A manual receipt with no catalogue offer: its own offer number stands.
  activation(4, {
    offer_id: 6105,
    catalog_offer_source: 'manual',
    createdAt: at('2026-10-31T14:00:00.000Z'),
  }),
  // A manual receipt that names no offer at all: skipped.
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
  // The oldest row starts the log: after the retention floor of 17 Aug.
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
  // Another shop's failure, and one that is not a plain code.
  tap(3, { offer_id: 6103 }),
  tap(4, {
    failure_code: 'not a plain code!',
    occurred_at: at('2026-10-30T10:00:00.000Z'),
  }),
  // Inside claim 12's window, which starts before the log does.
  tap(7, { occurred_at: at('2026-08-22T08:00:00.000Z') }),
  // Two more codes, so a fourth distinct one is left out.
  tap(9, {
    failure_code: 'THIRD_CODE',
    occurred_at: at('2026-10-30T12:00:00.000Z'),
  }),
  tap(10, {
    failure_code: 'FOURTH_CODE',
    occurred_at: at('2026-10-30T13:00:00.000Z'),
  }),
  // No partner named: not the shop's.
  tap(8, { partner: undefined }),
  // No offer known: not counted. And no code at all.
  tap(5, { offer_id: undefined }),
  tap(6, {
    failure_code: undefined,
    occurred_at: at('2026-10-30T11:00:00.000Z'),
  }),
];

// ---- late seeds: what the first 83 steps leave out ------------------------

/**
 * These rows go in after step 83, so every earlier recording stays as it was.
 * Each group has a member of its own, so a step shows one group alone: 5 the
 * tracked-order caps, 6 the advertiser fields, 7 the windows, 10 and 11 the
 * failed-tap read.
 */
const LATE_USERS = [5, 6, 7, 10, 11].map((n) =>
  seededUser(n, { market: 'TH' }),
);

const hoursAfter = (iso: string, hours: number) =>
  new Date(at(iso).getTime() + hours * 60 * 60 * 1000);
const minutesAfter = (iso: string, minutes: number) =>
  new Date(at(iso).getTime() + minutes * 60 * 1000);

/** Claims 25 to 29: sent to the partner, still at "sent", member 7's. */
const sentClaim = (n: number, over: Record<string, unknown>) =>
  claim(n, {
    user_id: member(7),
    status: 'under_review',
    createdAt: at('2026-10-01T01:00:00.000Z'),
    ...over,
  });

/** Claims 30 to 33: settled by the partner, member 7's. */
const settledClaim = (n: number, over: Record<string, unknown>) =>
  claim(n, {
    user_id: member(7),
    createdAt: at('2026-10-25T01:00:00.000Z'),
    ...over,
  });

const LATE_CLAIMS = [
  // 19 and 20: member 5's claims for the two tracked-order caps.
  claim(19, { user_id: member(5), createdAt: at('2026-11-14T01:00:00.000Z') }),
  claim(20, { user_id: member(5), createdAt: at('2026-11-14T02:00:00.000Z') }),
  // 21 to 24: member 6's orders, each named in a different advertiser field:
  // adv_sub1 (a Shopee checkout and order pair), then adv_sub3, 4 and 5 (a
  // Trip.com booking, whose adv_sub2 only names its type).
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
  // 25 to 29, against the recorded day (15 Nov 05:00; a step's own clock runs
  // a few hours past it). The "no answer" window is 30 days: 25 was sent 36
  // days ago and its partner record is linked (only that keeps it off the
  // list); 26 was sent 30 days and 11 hours ago, so a window of 31 days or
  // more would leave it out; 27 was sent 29 days ago, so a window of 29 days
  // or less would put it on the list; 28 and 29 were sent at the same moment,
  // so the list breaks the tie by id (29 goes in first, so the collection's
  // own order is the opposite of the list's).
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
  // 30 to 33: the stats count the last 7 days. 30 and 32 were settled 6 days
  // before the recorded day (counted); 31 and 33 were settled 7 days and 5
  // hours before it, just outside the week (a week of 8 days or more would
  // count them).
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
  // 34 and 35: the claims whose members' failed taps the last step reads.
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
  // Claim 19's order has eleven lines, an hour apart: the detail shows the
  // ten newest and never the oldest (conversion 7100).
  ...Array.from({ length: 11 }, (_, i) =>
    conversion(100 + i, 'ORD-1019', {
      user_id: member(5),
      datetime_conversion: hoursAfter('2026-11-02T00:00:00.000Z', i),
    }),
  ),
  // Claim 20's order has one line (7220) and twenty NEWER rows that name the
  // order in adv_sub3 only, their own order being another one. The read keeps
  // the newest twenty, the order check drops every one of them, and the real
  // line, the twenty-first, is never read.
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
  // Claims 21 to 24: the order sits in adv_sub1, 3, 4 and 5 and in no other.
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
  // Member 10: 201 failed taps in claim 34's window, a minute apart. The read
  // keeps the newest 200, so the oldest, the only one with its own code, is
  // never counted and the count is marked as a lower bound.
  ...Array.from({ length: 201 }, (_, i) =>
    tap(100 + i, {
      user_id: member(10),
      occurred_at: minutesAfter('2026-10-31T00:00:00.000Z', i),
      failure_code: i === 0 ? 'OLDEST_CODE' : 'BURST_CODE',
    }),
  ),
  // Member 11: three failed taps in claim 35's window and, the newest of all,
  // one that succeeded. Only failures count.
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

/**
 * A second seed, right before the last step: claim 36's order has one real
 * line (7320) and 19 NEWER rows that name the order in adv_sub3 only. The
 * real line is the 20th row read, the last one the read keeps, so it shows.
 * With claim 20 (its line is the 21st, so it never shows) the two steps pin
 * the read at exactly 20 rows.
 */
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

// ---- effects and helpers --------------------------------------------------

/** The command as the driver puts it on the wire (BSON round trip). */
function onTheWire(command: Record<string, unknown>): Record<string, unknown> {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(BSON.serialize(command, { ignoreUndefined: false }));
}

function sessionOf(command: Record<string, unknown>): string {
  if (command.autocommit === false) {
    return command.startTransaction === true
      ? 'starts a transaction'
      : 'in the transaction';
  }
  return 'no transaction';
}

/** Each command on the named collections with its session, plus commits and aborts. */
function commandLog(
  connection: () => Connection,
  collections: () => readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      const names = new Set(collections());
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        for (const entry of summarizeMongoCommand(
          event.commandName,
          onTheWire(event.command),
        )) {
          const collection = (entry as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push({
              ...(entry as Record<string, unknown>),
              session: sessionOf(event.command),
            });
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

/** A stack trace names the machine's paths, so a line is cut before its first frame. */
const withoutStack = (text: string): string => text.split('\n    at ')[0];

/**
 * A recording's log lines are plain ASCII: the exception filter's line holds
 * an arrow, so any other character is kept as its code point (`U+2192`).
 */
const asAscii = (text: string): string =>
  Array.from(text, (character) => {
    const code = character.codePointAt(0) as number;
    return (code >= 0x20 && code <= 0x7e) || character === '\n'
      ? character
      : `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
  }).join('');

/** Every Nest level and console call in the step, in order, without stacks. */
function everyLogLine(): EffectSource {
  let capture: ReturnType<typeof captureEveryLog> | undefined;
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const lines = (capture?.calls ?? []).map((call) => ({
        via: call.via,
        args: call.args.map((arg) =>
          asAscii(
            withoutStack(
              arg instanceof Error
                ? `${arg.name}: ${arg.message}`
                : typeof arg === 'string'
                  ? arg
                  : inspect(arg, { depth: 10 }),
            ),
          ),
        ),
      }));
      capture?.restore();
      capture = undefined;
      return lines;
    },
  };
}

/**
 * Waits a moment, with a real timer, before the effects after it are read: a
 * read that a failed `Promise.all` left in flight still reaches the driver,
 * and the step's commands must hold it whichever way the race went. It
 * records nothing (an effect that answers `undefined` is left out of the file).
 */
function settled(ms = 60): EffectSource {
  return {
    begin: () => undefined,
    end: () =>
      new Promise<undefined>((resolve) => {
        setTimeout(() => resolve(undefined), ms);
      }),
  };
}

/** A query that rejects when awaited or executed, whatever is chained on it. */
function rejecting(reason: unknown): unknown {
  const query: Record<string, unknown> = {};
  for (const method of [
    'sort',
    'skip',
    'limit',
    'lean',
    'select',
    'hint',
    'maxTimeMS',
    'session',
  ]) {
    query[method] = () => query;
  }
  query.exec = () => Promise.reject(reason);
  query.then = (
    onFulfilled: (value: unknown) => unknown,
    onRejected: (reason: unknown) => unknown,
  ) => Promise.reject(reason).then(onFulfilled, onRejected);
  return query;
}

describeLocalMongo(
  'admin missing orders, recorded responses (#6402 Part 29)',
  () => {
    jest.setTimeout(240_000);
    const connRef = (): Connection => connection();
    let side: Connection;
    const sideRef = (): Connection => side;
    const model = (name: string) =>
      connection().model(name) as unknown as Model<never>;
    const collectionOf = (name: string) =>
      model(name).collection.collectionName;
    const { replay, connection } = useRecordedApp(
      'admin-missing-orders',
      baseMongoUri!,
      {
        modules: [MissingOrdersRecordedModule],
        guards: [AuthAdminGuard, RateLimitGuard, WebMcpBudgetGuard],
        user: caller,
        // Read on every call: an order locked at Confirmed shows its locked
        // cashback in every step, and an order with none is priced live.
        env: { CASHBACK_LOCK_ENABLED: '1' },
        mongo: { monitorCommands: true, maxPoolSize: 1 },
        newRowsIn: [],
        effects: {
          settle: settled(),
          claims: changedRowsIn(sideRef, CLAIMS_COLLECTION),
          activity: changedRowsIn(sideRef, ACTIVITY, { omitInsertedId: true }),
          commands: commandLog(connRef, () =>
            [
              MissionOrder,
              Offer,
              User,
              Conversion,
              FeeRate,
              Deeplink,
              GototrackActivationEvent,
              TrackingTap,
            ]
              .map((m) => collectionOf(m.name))
              .concat(ACTIVITY),
          ),
          logs: everyLogLine(),
        },
      },
    );

    let clockStep = 0;

    /** The `nth` call (0: every call) of `target[method]` is answered by `answer`. */
    const answering = async (
      target: object,
      method: string,
      answer: () => unknown,
      run: () => Promise<void>,
      nth = 1,
    ) => {
      const holder = target as Record<string, (...args: unknown[]) => unknown>;
      const original = holder[method].bind(target);
      let calls = 0;
      const spy = jest.spyOn(holder, method).mockImplementation((...args) => {
        calls += 1;
        return nth === 0 || calls === nth ? answer() : original(...args);
      });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
    };

    /** Runs `run` while `collection` refuses the writes the validator names. */
    const refusing = async (
      collection: string,
      validator: Record<string, unknown>,
      run: () => Promise<void>,
    ) => {
      await side.db!.command({
        collMod: collection,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await run();
      } finally {
        await side.db!.command({
          collMod: collection,
          validator: {},
          validationLevel: 'off',
        });
      }
    };

    /**
     * Runs `rival` once, right after the first claim read of the step has
     * answered and before the service goes on: another request got there
     * first.
     */
    const afterClaimRead = async (
      rival: () => Promise<unknown>,
      run: () => Promise<void>,
    ) => {
      const target = model(MissionOrder.name) as unknown as {
        findById: (...args: unknown[]) => {
          lean: () => { exec: () => Promise<unknown> };
        };
      };
      const original = target.findById.bind(target);
      let armed = true;
      const spy = jest
        .spyOn(target as { findById: () => unknown }, 'findById')
        .mockImplementation((...args: unknown[]) => {
          const query = original(...args);
          return {
            lean: () => ({
              exec: async () => {
                const found = await query.lean().exec();
                if (armed) {
                  armed = false;
                  await rival();
                }
                return found;
              },
            }),
          } as never;
        });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
    };

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
        )
        .asPromise();
      for (const m of [MissionOrder, Offer, User, Deeplink, TrackingTap]) {
        await model(m.name).createIndexes();
      }
    });

    afterAll(async () => {
      await side?.close();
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

    /** One request, as `as` calls it. */
    const step = (
      name: string,
      req: RecordedRequest,
      as: Record<string, unknown> = {},
    ) =>
      it(name, async () => {
        Object.assign(caller, as);
        await replay(name, req);
      });

    // ---- an empty collection, then the claims go in -----------------------
    step('01-stats-no-claims', get(`${ROUTE}/stats`));

    /** Rows into the collection the model names (never a guessed name). */
    const seed = (m: { name: string }, rows: object[]) =>
      side.collection(collectionOf(m.name)).insertMany(rows as never[]);

    it('seeds the members, programmes, claims and tracked orders', async () => {
      await seed(User, USERS);
      await seed(Offer, PROGRAMMES);
      await seed(MissionOrder, CLAIMS);
      await seed(Conversion, CONVERSIONS);
    });

    // ---- the list with no fee rate and no tap log yet ----------------------
    step('02-list-before-fee-and-taps', list('limit=100'));

    it('03-list-tap-log-read-fails', async () => {
      await answering(
        model(TrackingTap.name),
        'findOne',
        () => rejecting(new Error('mongo down')),
        () => replay('03-list-tap-log-read-fails', list('search=ORD-1001')),
      );
    });

    it('seeds the fee rate and what the tracer reads', async () => {
      await seed(FeeRate, [FEE]);
      await seed(Deeplink, DEEPLINKS);
      await seed(GototrackActivationEvent, ACTIVATIONS);
      await seed(TrackingTap, TAPS);
    });

    // ---- stats ------------------------------------------------------------
    step('04-stats-all-claims', get(`${ROUTE}/stats`));
    step('05-stats-thai-admin', get(`${ROUTE}/stats`), thaiAdmin);
    step(
      '06-stats-admin-without-countries',
      get(`${ROUTE}/stats`),
      noCountries,
    );

    it('07-stats-programme-read-fails', async () => {
      await answering(
        model(Offer.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () => replay('07-stats-programme-read-fails', get(`${ROUTE}/stats`)),
      );
    });

    it('08-stats-fee-read-fails', async () => {
      await answering(
        model(FeeRate.name),
        'findOne',
        () => rejecting(new Error('mongo down')),
        () => replay('08-stats-fee-read-fails', get(`${ROUTE}/stats`)),
      );
    });

    // ---- list -------------------------------------------------------------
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
      await refusing(
        ACTIVITY,
        { action: { $ne: 'missing_order.list_viewed' } },
        () => replay('40-list-access-log-refused', list('search=ORD-1001')),
      );
    });

    it('41-list-claim-read-fails', async () => {
      await answering(
        model(MissionOrder.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () => replay('41-list-claim-read-fails', list('search=ORD-1001')),
      );
    });

    it('42-list-claim-count-fails', async () => {
      await answering(
        model(MissionOrder.name),
        'countDocuments',
        () => rejecting(new Error('mongo down')),
        () => replay('42-list-claim-count-fails', list('search=ORD-1001')),
      );
    });

    it('43-list-name-read-fails', async () => {
      await answering(
        model(Offer.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () => replay('43-list-name-read-fails', list(`userId=${member(4)}`)),
      );
    });

    it('44-list-link-read-fails', async () => {
      await answering(
        model(Deeplink.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () => replay('44-list-link-read-fails', list('search=ORD-1001')),
      );
    });

    it('45-list-failed-tap-read-fails', async () => {
      await answering(
        model(TrackingTap.name),
        'find',
        () => rejecting('mongo down'),
        () =>
          replay('45-list-failed-tap-read-fails', list(`userId=${member(2)}`)),
        0,
      );
    });

    it('46-list-tracked-order-read-fails', async () => {
      await answering(
        model(Conversion.name),
        'find',
        () => rejecting(new Error('mongo down')),
        () =>
          replay('46-list-tracked-order-read-fails', list('search=ORD-1006')),
      );
    });

    // ---- one claim --------------------------------------------------------
    step('47-detail-with-taps', get(`${ROUTE}/${claimId(1)}`));
    step('48-detail-paid-order', get(`${ROUTE}/${claimId(7)}`));
    step('49-detail-unknown-claim', get(`${ROUTE}/${idOf(3, 999)}`));
    step('50-detail-id-malformed', get(`${ROUTE}/not-an-id`));
    step('51-detail-outside-markets', get(`${ROUTE}/${claimId(9)}`), thaiAdmin);
    step('52-detail-member-gone', get(`${ROUTE}/${claimId(11)}`), thaiAdmin);

    it('53-detail-access-log-refused', async () => {
      await refusing(
        ACTIVITY,
        { action: { $ne: 'missing_order.detail_viewed' } },
        () =>
          replay('53-detail-access-log-refused', get(`${ROUTE}/${claimId(3)}`)),
      );
    });

    it('54-detail-claim-read-fails', async () => {
      await answering(
        model(MissionOrder.name),
        'findById',
        () => rejecting(new Error('mongo down')),
        () =>
          replay('54-detail-claim-read-fails', get(`${ROUTE}/${claimId(3)}`)),
      );
    });

    // ---- submit -----------------------------------------------------------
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
          side
            .collection(CLAIMS_COLLECTION)
            .updateOne(
              { _id: claimId(15) as never },
              { $set: { status: 'under_review' } },
            ),
        () => replay('64-submit-sent-by-another-first', submit(15)),
      );
    });

    it('65-submit-activity-refused', async () => {
      await refusing(
        ACTIVITY,
        { action: { $ne: 'missing_order.submitted' } },
        () => replay('65-submit-activity-refused', submit(12)),
      );
    });

    it('66-submit-claim-write-refused', async () => {
      await refusing(
        CLAIMS_COLLECTION,
        { status: { $ne: 'under_review' } },
        () => replay('66-submit-claim-write-refused', submit(12)),
      );
    });

    step('67-submit-claim-without-owner', submit(16));

    it('68-submit-claim-read-fails', async () => {
      await answering(
        model(MissionOrder.name),
        'findById',
        () => rejecting(new Error('mongo down')),
        () => replay('68-submit-claim-read-fails', submit(12)),
      );
    });

    // ---- notes ------------------------------------------------------------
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
            side
              .collection(CLAIMS_COLLECTION)
              .deleteOne({ _id: claimId(11) as never }),
          () => replay('75-note-claim-deleted-meanwhile', note(11, 'x')),
        );
      } finally {
        // Put the claim back whatever the replay did: steps 76 to 83 read the
        // collection, and a claim left deleted would bury the real failure
        // under a run of unrelated ones. An upsert, because a replay that
        // failed before the rival ran leaves the claim in place.
        await side
          .collection(CLAIMS_COLLECTION)
          .replaceOne(
            { _id: claimId(11) as never },
            { ...CLAIMS[10] } as never,
            {
              upsert: true,
            },
          );
      }
    });

    it('76-note-activity-refused', async () => {
      await refusing(
        ACTIVITY,
        { action: { $ne: 'missing_order.note_added' } },
        () => replay('76-note-activity-refused', note(12, 'x')),
      );
    });

    it('77-note-claim-write-refused', async () => {
      await refusing(CLAIMS_COLLECTION, { notes: { $size: 0 } }, () =>
        replay('77-note-claim-write-refused', note(12, 'x')),
      );
    });

    it('78-note-claim-read-fails', async () => {
      await answering(
        model(MissionOrder.name),
        'findById',
        () => rejecting(new Error('mongo down')),
        () => replay('78-note-claim-read-fails', note(12, 'x')),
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

    // ---- the page size and the page number, past their bounds -------------
    // `limit` is clamped to 1..100 (0 reads as the default 20) and `page` to
    // at least 1. Each step is a narrow list, so the answer is the `meta`
    // block and a few rows.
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

    // ---- a search that reaches a claim through one field only --------------
    step('89-list-search-email-only', list('search=synthetic-8%40example'));
    step('90-list-search-programme-name-only', list('search=Charlie'));

    it('seeds the claims, orders and taps the last steps read', async () => {
      await seed(User, LATE_USERS);
      await seed(MissionOrder, LATE_CLAIMS);
      await seed(Conversion, LATE_CONVERSIONS);
      await seed(TrackingTap, LATE_TAPS);
    });

    // ---- the caps on the tracked lines, and the advertiser fields ----------
    step('91-detail-11-lines-shows-10', get(`${ROUTE}/${claimId(19)}`));
    step('92-detail-line-past-read-cap', get(`${ROUTE}/${claimId(20)}`));
    step('93-list-order-in-each-adv-sub', list(`userId=${member(6)}`));

    // ---- the windows and the failed-tap read, with their decoys ------------
    step('94-list-stage-no-answer-edges', list('stage=no_answer'));
    step('95-stats-week-and-no-answer-edges', get(`${ROUTE}/stats`));
    step('96-list-failed-taps-cap-and-success', list('search=ORD-F-'));

    // ---- the read cap from below: the real line is the 20th row read -------
    it('seeds the order whose line is the last one read', async () => {
      await seed(MissionOrder, [LATE_CLAIM_AT_THE_CAP]);
      await seed(Conversion, LATE_CONVERSIONS_AT_THE_CAP);
    });
    step('97-detail-line-at-read-cap', get(`${ROUTE}/${claimId(36)}`));
  },
);
