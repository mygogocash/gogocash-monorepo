import { NotFoundException } from '@nestjs/common';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection } from 'mongoose';
import request from 'supertest';

import { ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH } from '@gogocash/contracts';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AdminService } from 'src/admin/admin.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { JobService } from 'src/withdraw/cronjob/job.service';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import {
  RECORDING_ADMIN,
  pinObjectIds,
  rowChanges,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  rejectCalls,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { rejectAtExec, withEnv } from '../gogopass/testing/recorded-reads';
import { AdminMoneyOperationsController } from './admin-money-operations.controller';
import { ADMIN_MONEY_OPERATIONS_PORT_PROVIDER } from './admin-money-operations.mongo.adapter';
import { AdminMoneyOperationsService } from './admin-money-operations.service';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
  AdminMoneyOperationPreviewSchema,
  AdminMoneyOperationSchema,
} from './schemas/admin-money-operation.schema';
import {
  STAND_IN_WRITES,
  outsideServices,
  type OutsideScript,
} from './testing/outside-services';
import {
  ACCOUNTS,
  CLAIMS,
  CONVERSIONS,
  LINKS,
  OFFERS,
  PEOPLE,
  WITHDRAWALS,
  a,
  account,
  at,
  claim,
  conversion,
  heldId,
  heldRow,
  link,
  orderNumber,
  p,
  person,
  shopKey,
  unclaimedId,
} from './testing/recorded-money-rows';
import {
  STEP_CLOCK,
  beforeExec,
  buildIndexFence,
  capturedProvider,
  fixedId,
  forgetIndexFence,
  newRowsVia,
  pinPreviewTokens,
  previewToken,
  rejectAtToArray,
  replaceRows,
  stepNumber,
  warmPool,
  wireCommands,
  type Row,
} from './testing/recording-effects';

/**
 * #6405 Part 1: what ten `admin/money-operations` routes answer, which driver
 * commands they send, which rows they change, which Platform activity rows
 * they write and what they hand the two services outside the folder,
 * recorded on today's code before the folder moves behind the data-access
 * layer (Parts 3 and 4): the held conversions (list, rules, preview,
 * decide), the Unclaimed list, claim-attach (preview, apply) and MyCashback
 * ownership (stranded list, preview, adjudicate). The six partner re-read
 * routes are in `admin-money-operations-refresh.recorded.mongo.spec.ts`.
 *
 * The folder has no module of its own (`admin.module.ts` lists its controller
 * and service), so `MoneyOperationsRecordedModule` wires what production
 * wires: the controller, the service and its nine models, the activity
 * service and the admin scope. `AuthAdminGuard` is replaced; the real
 * `RolesGuard` runs.
 *
 * STAND-INS (`testing/outside-services.ts`): `AdminService` (the reviewed
 * release) and `ConversionIngestService` (the click-proof reads, the Keep
 * writes, the claim attach). Each step keeps what they were called with
 * (`adminService`, `ingest`); what they answer is the step's script, not the
 * real service's. `JobService` is never called by these routes; it is an
 * empty object, so a call would fail the step.
 *
 * THE CLOCK. Every step reads `STEP_CLOCK` (12:00 on 15/11/2099 in Bangkok)
 * plus its own number in minutes, so no preview this file stores is ever past
 * its TTL on the server, and a step run alone answers as it does here.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte
 * for byte); every driver command on the ten collections the routes touch,
 * whole, the reads a route starts together in sorted order; every row change
 * of those collections (read through a second connection); the new rows of
 * `admin_activity_events`; every log line; and the stand-ins' calls. An apply
 * step makes its own preview first, outside the recording, so each step
 * starts from its seed alone.
 */
const outside = outsideServices(() => app.connection());
const captured = capturedProvider(AdminMoneyOperationsService);

/** Bound once the app boots, so the stand-ins can reach its connection. */
const app = {
  connection: (): Connection => {
    throw new Error('The app has not booted.');
  },
};

@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      { name: AdminMoneyOperation.name, schema: AdminMoneyOperationSchema },
      {
        name: AdminMoneyOperationPreview.name,
        schema: AdminMoneyOperationPreviewSchema,
      },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
    ]),
  ],
  controllers: [AdminMoneyOperationsController],
  providers: [
    AdminMoneyOperationsService,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
    RolesGuard,
    { provide: AdminService, useValue: outside.adminService },
    { provide: ConversionIngestService, useValue: outside.ingest },
    { provide: JobService, useValue: {} },
    captured.provider,
  ],
})
class MoneyOperationsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const BASE = '/admin/money-operations';
const get = (path: string): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}${path}`,
});
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: `${BASE}${path}`,
  body,
});

const REASON = 'Synthetic reason the reviewer checked';
const OTHER_NOTE = 'Synthetic note the reviewer typed now';

/** The request id an apply sends: plainly fake, one per step and letter. */
const requestId = (name: string, letter = 'a') =>
  `recorded-request-${stepNumber(name).padStart(4, '0')}-${letter}`;

/** The confirm fields of an apply that names the step's `n`th preview. */
const confirmed = (name: string, n = 1, letter = 'a'): Row => ({
  reason: REASON,
  confirm: true,
  preview_token: previewToken(name, n),
  idempotency_key: requestId(name, letter),
});

const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});
const REGION = (...ids: string[]): Row => ({
  scope: { kind: 'region', regionIds: ids },
});
const CUSTOM = (...permissions: string[]): Row => ({
  role: 'custom-role-recorded',
  permissions,
});
const SECOND_ADMIN: Row = {
  sub: 'second-recorder-admin',
  username: 'second@example.invalid',
};

const SWITCH = 'MYCASHBACK_ADJUDICATION_ENABLED';
const ON = { [SWITCH]: 'true' };

// ---------------------------------------------------------------------------
// What a step asks for
// ---------------------------------------------------------------------------

type SeedName =
  | 'conversions'
  | 'users'
  | 'links'
  | 'offers'
  | 'claims'
  | 'accounts'
  | 'withdrawals';

/** A request a step makes before its recorded one, outside the recording. */
type Setup = { path: string; body: (name: string) => Row; as?: Row };

/** Rows of the database through the second connection, for a step's set-up. */
type Db = {
  update(model: string, filter: Row, update: Row): Promise<unknown>;
  insert(model: string, rows: Row[]): Promise<unknown>;
  remove(model: string, filter: Row): Promise<unknown>;
};

type Fail =
  | { model: string; method: string; calls: number[]; how?: 'exec' | 'reject' }
  | { model: string; collectionFind: number[] };

type Opts = {
  as?: Row;
  env?: Record<string, string | undefined>;
  /** Rows a step adds to the seed; `now` is the step's own clock. */
  extra?: (now: Date) => Partial<Record<SeedName, Row[]>>;
  /** Seed collections a step replaces whole. */
  only?: Partial<Record<SeedName, Row[]>>;
  /** Runs (`admin_money_operations` rows) a step starts with. */
  runs?: (now: Date) => Row[];
  script?: OutsideScript;
  /** Previews, then applies, made before the recorded request. */
  previews?: Setup[];
  applies?: Setup[];
  /** Runs after the set-up, before the recorded request (another writer). */
  between?: (db: Db) => Promise<unknown>;
  /** The clock moves this many milliseconds after the set-up. */
  later?: number;
  fail?: Fail[];
  /** Runs right before the first `model.create` (another writer). */
  beforeCreate?: { model: string; rival: (db: Db) => Promise<unknown> };
  /** Runs right before the nth call of `model.method` (another writer). */
  seam?: {
    model: string;
    method: string;
    nth: number;
    rival: (db: Db) => Promise<unknown>;
  };
  /** The service's index fence: built inside the step, or failing there. */
  fence?: 'build' | 'fail';
};

type Step = [
  name: string,
  req: RecordedRequest | ((name: string) => RecordedRequest),
  opts?: Opts,
];

const read = (model: string, method: string, ...calls: number[]): Fail => ({
  model,
  method,
  calls,
});
const reject = (model: string, method: string, ...calls: number[]): Fail => ({
  model,
  method,
  calls,
  how: 'reject',
});
const entryFails = (...calls: number[]): Fail =>
  reject(AdminActivityEvent.name, 'create', ...(calls.length ? calls : [1]));

// ---------------------------------------------------------------------------
// Held conversions: list and rules
// ---------------------------------------------------------------------------

/**
 * What the click-proof stand-in answers for the members' shops: member 1's
 * Involve shop holds link 1 and member 1's Optimise shop link 7, member 5's
 * shop link 6. Every other shop holds no accepted link.
 */
const MINTS: OutsideScript['mints'] = {
  [shopKey(1)]: { ids: [link(1).toHexString()], firstAt: at('09-01T03:00') },
  [shopKey(1, 305, 'optimise', 88)]: {
    ids: [link(7).toHexString()],
    firstAt: at('10-30T03:00'),
  },
  [shopKey(5)]: { ids: [link(6).toHexString()], firstAt: at('10-30T03:00') },
};
const minting = (extra: OutsideScript['mints'] = {}): OutsideScript => ({
  mints: { ...MINTS, ...extra },
});

/** `n` held rows with nothing but the hold, so no link or name is read. */
const bareHeldRows = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    _id: fixedId(0x2b, i + 1),
    conversion_id: 70000 + i,
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    createdAt: new Date(at('10-01T00:00').getTime() + i * 1000),
  }));

const HELD_LIST_STEPS: Step[] = [
  [
    '001-viewer-lists-the-held-rows-oldest-first-with-each-rows-evidence',
    get('/held-conversions'),
    { as: { role: 'viewer' }, script: minting() },
  ],
  [
    '002-include-review-adds-each-member-name-and-click-proof',
    get('/held-conversions?include_review=true'),
    { script: minting() },
  ],
  [
    '003-include-review-in-capitals-adds-nothing',
    get('/held-conversions?include_review=TRUE'),
    { script: minting() },
  ],
  ['004-another-query-key-is-refused', get('/held-conversions?page=2')],
  [
    '005-country-team-is-refused-and-nothing-is-read',
    get('/held-conversions'),
    { as: COUNTRY('TH') },
  ],
  [
    '006-region-team-is-refused-and-nothing-is-read',
    get('/held-conversions'),
    { as: REGION('sea') },
  ],
  [
    '007-custom-role-is-refused-whatever-permission-it-holds',
    get('/held-conversions'),
    { as: CUSTOM('conversion:manage') },
  ],
  [
    '008-held-row-read-fails',
    get('/held-conversions'),
    { fail: [read(Conversion.name, 'find', 1)] },
  ],
  [
    '009-link-read-fails',
    get('/held-conversions'),
    { fail: [{ model: Deeplink.name, collectionFind: [1] }] },
  ],
  [
    '010-brand-read-of-the-shops-fails',
    get('/held-conversions'),
    { fail: [{ model: Offer.name, collectionFind: [1] }] },
  ],
  [
    '011-review-name-read-fails-and-the-list-answers-with-no-names',
    get('/held-conversions?include_review=true'),
    { script: minting(), fail: [read(User.name, 'find', 1)] },
  ],
  [
    '012-review-shop-read-fails-and-no-later-shop-is-read',
    get('/held-conversions?include_review=true'),
    { script: minting({ [shopKey(2)]: 'fails' }) },
  ],
  [
    '013-held-row-whose-payout-is-not-a-plain-decimal-fails-the-whole-list',
    get('/held-conversions'),
    { extra: () => ({ conversions: [heldRow(20, { payout: '12,50' })] }) },
  ],
  [
    '014-no-held-row-lists-nothing',
    get('/held-conversions'),
    { only: { conversions: [] } },
  ],
  [
    '015-review-of-a-shop-with-no-accepted-link-counts-every-click-as-other',
    get('/held-conversions?include_review=true'),
    { only: { conversions: [heldRow(1, { user_id: person(1) })] } },
  ],
  [
    '016-held-rows-past-500-are-cut-and-the-list-says-so',
    get('/held-conversions'),
    { only: { conversions: bareHeldRows(501) } },
  ],
  [
    '017-exactly-500-held-rows-are-listed-whole',
    get('/held-conversions'),
    { only: { conversions: bareHeldRows(500) } },
  ],
  [
    '018-rows-with-an-odd-amount-currency-or-network-are-listed-by-rule',
    get('/held-conversions?include_review=true'),
    {
      script: minting(),
      only: {
        conversions: [
          heldRow(24, {
            user_id: person(2),
            source: undefined,
            currency: undefined,
          }),
          heldRow(25, { payout: { amount: 1 } }),
        ],
      },
    },
  ],
  [
    '020-viewer-reads-the-two-hold-rules',
    get('/held-conversion-rules'),
    { as: { role: 'viewer' } },
  ],
  [
    '021-country-team-is-refused-the-rules',
    get('/held-conversion-rules'),
    { as: COUNTRY('TH') },
  ],
  [
    '022-custom-role-is-refused-the-rules',
    get('/held-conversion-rules'),
    { as: CUSTOM('conversion:manage') },
  ],
];

// ---------------------------------------------------------------------------
// Held conversions: preview
// ---------------------------------------------------------------------------

const preview = (id: string, extra: Row = {}) =>
  post('/held-conversions/preview', { conversion_id: id, ...extra });

const HELD_PREVIEW_STEPS: Step[] = [
  [
    '030-approver-previews-an-open-hold-and-release-and-keep-are-offered',
    preview(heldId(1)),
    { as: { role: 'approver' }, script: minting() },
  ],
  [
    '031-preview-with-review-sends-the-member-name-and-click-proof',
    preview(heldId(1), { include_review: true }),
    { script: minting() },
  ],
  ['032-released-row-offers-no-release-and-no-keep', preview(heldId(6))],
  [
    '033-row-no-longer-held-offers-neither',
    preview(heldId(18)),
    { script: minting() },
  ],
  ['034-row-waiting-for-an-fx-rate-offers-keep-only', preview(heldId(3))],
  ['035-row-held-for-another-reason-offers-neither', preview(heldId(19))],
  ['036-row-without-the-partner-status-offers-keep-only', preview(heldId(4))],
  ['037-row-the-partner-rejected-offers-keep-only', preview(heldId(5))],
  ['038-row-the-amount-guard-holds-offers-keep-only', preview(heldId(8))],
  [
    '039-row-whose-release-was-refused-before-offers-keep-only',
    preview(heldId(7)),
  ],
  [
    '040-kept-row-offers-a-note-change-with-its-current-note',
    preview(heldId(9)),
    { script: minting() },
  ],
  [
    '041-kept-row-whose-note-changed-shows-the-changed-note',
    preview(heldId(10)),
  ],
  [
    '042-row-kept-before-the-record-shows-the-stamped-note',
    preview(heldId(11)),
  ],
  [
    '043-row-with-a-receipt-that-cannot-be-read-counts-as-released',
    preview(heldId(13)),
  ],
  [
    '044-click-proof-that-cannot-be-read-holds-release-back-and-keep-stays',
    preview(heldId(1)),
    { script: minting({ [shopKey(1)]: 'fails' }) },
  ],
  [
    '045-the-rows-own-refusal-comes-before-the-unread-click-proof',
    preview(heldId(3)),
    { script: minting({ [shopKey(3)]: 'fails' }) },
  ],
  [
    '046-row-that-names-no-member-reads-no-shop-and-offers-release',
    preview(heldId(20)),
    { extra: () => ({ conversions: [heldRow(20)] }) },
  ],
  [
    '047-row-with-no-offer-reads-no-click-proof-shop-and-offers-release',
    preview(heldId(21)),
    {
      extra: () => ({
        conversions: [heldRow(21, { user_id: person(1), offer_id: undefined })],
      }),
    },
  ],
  ['048-unknown-conversion-is-not-found', preview('9999')],
  [
    '049-conversion-id-with-spaces-around-it-is-read-trimmed',
    preview(`  ${heldId(4)}  `),
  ],
  [
    '050-conversion-id-with-a-character-outside-the-pattern-is-refused',
    preview(`${heldId(4)}!`),
  ],
  ['051-blank-conversion-id-is-refused', preview('   ')],
  ['052-another-body-key-is-refused', preview(heldId(4), { market: 'TH' })],
  [
    '053-include-review-sent-as-the-text-true-sends-the-facts',
    preview(heldId(4), { include_review: 'true' }),
  ],
  [
    '054-include-review-sent-as-another-word-sends-no-facts',
    preview(heldId(4), { include_review: 'yes' }),
  ],
  [
    '055-country-team-is-refused-the-preview',
    preview(heldId(4)),
    { as: COUNTRY('TH') },
  ],
  [
    '056-support-is-refused-the-preview',
    preview(heldId(4)),
    { as: { role: 'support' } },
  ],
  [
    '057-custom-role-with-conversion-manage-previews',
    preview(heldId(4)),
    { as: CUSTOM('conversion:manage') },
  ],
  [
    '058-custom-role-without-conversion-manage-is-refused',
    preview(heldId(4)),
    { as: CUSTOM('withdraw:approve') },
  ],
  [
    '059-admin-with-no-identity-is-refused-before-anything-is-read',
    preview(heldId(4)),
    { as: { sub: undefined } },
  ],
  [
    '060-held-row-read-fails',
    preview(heldId(4)),
    { fail: [read(Conversion.name, 'findOne', 1)] },
  ],
  [
    '061-link-read-fails',
    preview(heldId(4)),
    { fail: [{ model: Deeplink.name, collectionFind: [1] }] },
  ],
  [
    '062-preview-write-fails-and-nothing-is-saved',
    preview(heldId(4)),
    { fail: [reject(AdminMoneyOperationPreview.name, 'create', 1)] },
  ],
  [
    '063-first-preview-builds-the-index-fence-before-it-saves',
    preview(heldId(4)),
    { fence: 'build' },
  ],
  [
    '064-index-fence-that-cannot-be-built-answers-503-and-saves-nothing',
    preview(heldId(4)),
    { fence: 'fail' },
  ],
  [
    '066-preview-with-review-of-a-row-that-names-no-member-reads-no-name',
    preview(heldId(20), { include_review: true }),
    { extra: () => ({ conversions: [heldRow(20)] }) },
  ],
  [
    '067-preview-with-review-of-a-row-whose-member-is-not-an-id-reads-its-links-and-no-shop',
    preview(heldId(23), { include_review: true }),
    {
      extra: () => ({
        conversions: [heldRow(23, { user_id: 'guest-member' })],
      }),
    },
  ],
  [
    '068-preview-with-review-of-a-row-with-no-order-date-counts-no-clicks',
    preview(heldId(22), { include_review: true }),
    {
      script: minting(),
      extra: () => ({
        conversions: [
          heldRow(22, { user_id: person(1), datetime_conversion: undefined }),
        ],
      }),
    },
  ],
  [
    '069-preview-of-a-conversion-that-stores-nothing-but-its-id',
    preview('9026'),
    {
      extra: () => ({
        conversions: [{ _id: conversion(26), conversion_id: 9026 }],
      }),
    },
  ],
  [
    '065-review-name-read-fails-and-the-preview-is-saved-with-no-name',
    preview(heldId(1), { include_review: true }),
    { script: minting(), fail: [read(User.name, 'find', 1)] },
  ],
];

// ---------------------------------------------------------------------------
// Held conversions: decide
// ---------------------------------------------------------------------------

const previewOf = (id: string, as?: Row): Setup => ({
  path: '/held-conversions/preview',
  body: () => ({ conversion_id: id }),
  ...(as ? { as } : {}),
});
const decide =
  (id: string, decision: 'release' | 'keep', extra: Row = {}) =>
  (name: string): RecordedRequest =>
    post('/held-conversions/decide', {
      conversion_id: id,
      decision,
      ...confirmed(name),
      ...extra,
    });
const decided = (
  id: string,
  decision: 'release' | 'keep',
  extra: Row = {},
): Setup => ({
  path: '/held-conversions/decide',
  body: (name) => ({
    conversion_id: id,
    decision,
    ...confirmed(name),
    ...extra,
  }),
});

const RELEASED = () => ({
  released: true,
  conversion_id: heldId(1),
  restored_status: 'approved',
});
const releases = (extra: OutsideScript = {}): OutsideScript => ({
  ...minting(),
  release: RELEASED,
  ...extra,
});

/** A run (`admin_money_operations` row) a step starts with. */
function run(n: number, now: Date, extra: Row): Row {
  return {
    _id: fixedId(0x27, n),
    idempotency_key: `recorded-request-seeded-${n}`,
    operation: 'held_conversion.release',
    lock_key: `held:${heldId(1)}`,
    status: 'running',
    actor_id: RECORDING_ADMIN.sub,
    actor_label: RECORDING_ADMIN.username,
    reason: REASON,
    params_key: `{"conversion_id":"${heldId(1)}","decision":"release"}`,
    preview_token: 'recorded-token-of-a-seeded-run-01',
    started_at: now,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}
const MINUTE_MS = 60 * 1000;
const ago = (now: Date, minutes: number) =>
  new Date(now.getTime() - minutes * MINUTE_MS);

/** A seeded run that owns this step's request id. */
const ownRun = (name: string, now: Date, extra: Row = {}) =>
  run(1, now, { idempotency_key: requestId(name), ...extra });

/** A start time a millisecond past a held decide's 30 minutes. */
const staleSince = (now: Date) => new Date(ago(now, 30).getTime() - 1);

/**
 * A partner refresh on a lock of its own, 45 minutes in: older than a held
 * decide's 30 minutes, yet inside its own 90 (`lockStaleMsOf`). Only the
 * stale sweep's request id keeps it running when a held decide ends a run.
 */
const refreshRun = (now: Date): Row =>
  run(3, ago(now, 45), {
    operation: 'partner.refresh',
    lock_key: 'reread:optimise:month:2099-10',
    params_key: '{"cohort":"2099-10","offer_id":null,"partner":"optimise"}',
  });

/** Another row's run (held row 4), as stored before this step's own run. */
const otherRowRun = (n: number, started: Date, extra: Row): Row =>
  run(n, started, {
    lock_key: `held:${heldId(4)}`,
    params_key: `{"conversion_id":"${heldId(4)}","decision":"release"}`,
    ...extra,
  });

/** A second writer marks run `key` completed right before the stale sweep. */
const finishesBeforeTheSweep = (
  key: string,
  extra: Row = {},
): Opts['seam'] => ({
  model: AdminMoneyOperation.name,
  method: 'updateMany',
  nth: 1,
  rival: (db) =>
    db.update(
      AdminMoneyOperation.name,
      { idempotency_key: key },
      { $set: { status: 'completed', finished_at: new Date(), ...extra } },
    ),
});

const HELD_DECIDE_STEPS: Step[] = [
  [
    '070-release-goes-through-the-reviewed-release-and-completes',
    decide(heldId(1), 'release'),
    { script: releases(), previews: [previewOf(heldId(1))] },
  ],
  [
    '071-release-the-reviewed-release-refuses-is-recorded-as-refused',
    decide(heldId(1), 'release'),
    {
      script: releases({
        release: () => ({ released: false, reason: 'lifecycle_refused' }),
      }),
      previews: [previewOf(heldId(1))],
    },
  ],
  [
    '072-release-of-a-row-waiting-for-fx-is-refused-before-the-reviewed-release',
    decide(heldId(3), 'release'),
    { script: releases(), previews: [previewOf(heldId(3))] },
  ],
  [
    '073-release-a-preview-could-not-prove-is-refused-as-click-proof-unread',
    decide(heldId(1), 'release'),
    {
      script: releases({ mints: { ...MINTS, [shopKey(1)]: 'fails' } }),
      previews: [previewOf(heldId(1))],
    },
  ],
  [
    '074-release-the-reviewed-release-cannot-find-answers-404-and-the-run-fails',
    decide(heldId(1), 'release'),
    {
      script: releases({
        release: () => {
          throw new NotFoundException('That conversion does not exist.');
        },
      }),
      previews: [previewOf(heldId(1))],
    },
  ],
  [
    '075-release-that-fails-in-the-store-answers-500-and-the-run-fails',
    decide(heldId(1), 'release'),
    {
      script: releases({
        release: () => {
          throw new Error('mongo down');
        },
      }),
      previews: [previewOf(heldId(1))],
    },
  ],
  [
    '076-refusal-entry-that-cannot-be-written-fails-the-run',
    decide(heldId(3), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(3))],
      fail: [entryFails()],
    },
  ],
  [
    '077-entry-of-a-refusal-by-the-reviewed-release-that-cannot-be-written-fails-the-run',
    decide(heldId(1), 'release'),
    {
      script: releases({
        release: () => ({ released: false, reason: 'lifecycle_refused' }),
      }),
      previews: [previewOf(heldId(1))],
      fail: [entryFails()],
    },
  ],
  [
    '078-a-stored-preview-whose-summary-is-not-an-object-lets-the-release-through',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      between: (db) =>
        db.update(
          AdminMoneyOperationPreview.name,
          {},
          {
            $set: { summary: 'replaced' },
          },
        ),
    },
  ],
  [
    '079-a-stored-preview-whose-release-part-is-not-an-object-lets-the-release-through',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      between: (db) =>
        db.update(
          AdminMoneyOperationPreview.name,
          {},
          {
            $set: { 'summary.release': 'replaced' },
          },
        ),
    },
  ],
  [
    '079b-a-stored-refusal-that-is-not-text-lets-the-release-through',
    decide(heldId(1), 'release'),
    {
      script: releases({ mints: { ...MINTS, [shopKey(1)]: 'fails' } }),
      previews: [previewOf(heldId(1))],
      between: (db) =>
        db.update(
          AdminMoneyOperationPreview.name,
          {},
          {
            $set: { 'summary.release.refusal': 7 },
          },
        ),
    },
  ],
  [
    '080-first-keep-records-the-decision-and-its-entry-in-one-transaction',
    decide(heldId(1), 'keep'),
    { script: minting(), previews: [previewOf(heldId(1))] },
  ],
  [
    '081-keep-on-a-released-row-is-refused-and-writes-only-its-run-record',
    decide(heldId(6), 'keep'),
    { previews: [previewOf(heldId(6))] },
  ],
  [
    '082-keep-whose-write-matches-nothing-is-refused-and-has-no-entry',
    decide(heldId(4), 'keep'),
    { script: { keep: false }, previews: [previewOf(heldId(4))] },
  ],
  [
    '083-keep-whose-entry-cannot-be-written-rolls-the-keep-back',
    decide(heldId(4), 'keep'),
    { previews: [previewOf(heldId(4))], fail: [entryFails()] },
  ],
  [
    '084-keep-whose-write-fails-answers-500',
    decide(heldId(4), 'keep'),
    { script: { keep: 'fails' }, previews: [previewOf(heldId(4))] },
  ],
  [
    '085-keep-of-a-row-with-no-amount-or-currency-records-them-as-null',
    decide(heldId(16), 'keep'),
    { previews: [previewOf(heldId(16))] },
  ],
  [
    '090-note-change-on-a-kept-row-records-the-new-note',
    decide(heldId(9), 'keep', { reason: OTHER_NOTE }),
    { script: minting(), previews: [previewOf(heldId(9))] },
  ],
  [
    '091-the-same-note-again-is-refused-as-already-kept',
    decide(heldId(9), 'keep', {
      reason: '  Synthetic note of the first keep  ',
    }),
    { script: minting(), previews: [previewOf(heldId(9))] },
  ],
  [
    '092-row-kept-since-the-preview-is-refused',
    decide(heldId(4), 'keep'),
    {
      previews: [previewOf(heldId(4))],
      between: (db) =>
        db.update(
          Conversion.name,
          { conversion_id: 9004 },
          {
            $set: {
              hold_keep: {
                at: at('11-14T03:00'),
                by: 'another-keeper@example.invalid',
                note: 'Synthetic note of another keep',
              },
            },
          },
        ),
    },
  ],
  [
    '093-note-changed-since-the-preview-is-refused',
    decide(heldId(10), 'keep', { reason: OTHER_NOTE }),
    {
      previews: [previewOf(heldId(10))],
      between: (db) =>
        db.update(
          Conversion.name,
          { conversion_id: 9010 },
          { $set: { 'hold_keep.note_change.note': 'Synthetic later note' } },
        ),
    },
  ],
  [
    '094-note-change-on-a-row-kept-before-the-record-passes-the-stamp',
    decide(heldId(11), 'keep', { reason: OTHER_NOTE }),
    { previews: [previewOf(heldId(11))] },
  ],
  [
    '095-note-change-that-misses-on-a-hold-still-open-is-note-changed',
    decide(heldId(10), 'keep', { reason: OTHER_NOTE }),
    { script: { keepNote: false }, previews: [previewOf(heldId(10))] },
  ],
  [
    '096-note-change-that-misses-after-the-row-was-released-meanwhile-is-not-an-open-hold',
    decide(heldId(10), 'keep', { reason: OTHER_NOTE }),
    {
      script: {
        keepNote: false,
        duringKeep: () =>
          heldDb().update(
            Conversion.name,
            { conversion_id: 9010 },
            {
              $set: {
                hold_release: {
                  at: at('11-14T03:00'),
                  by: 'reviewer@example.invalid',
                  reason: 'unmatched_attribution',
                },
              },
            },
          ),
      },
      previews: [previewOf(heldId(10))],
    },
  ],
  [
    '097-note-change-whose-entry-cannot-be-written-rolls-back',
    decide(heldId(10), 'keep', { reason: OTHER_NOTE }),
    { previews: [previewOf(heldId(10))], fail: [entryFails()] },
  ],
  [
    '098-note-change-whose-write-fails-answers-500',
    decide(heldId(10), 'keep', { reason: OTHER_NOTE }),
    { script: { keepNote: 'fails' }, previews: [previewOf(heldId(10))] },
  ],
];

const RUN_APPLY_STEPS: Step[] = [
  [
    '099-note-change-on-a-row-kept-with-no-note-records-the-new-note',
    decide(heldId(27), 'keep'),
    {
      previews: [previewOf(heldId(27))],
      extra: () => ({
        conversions: [
          heldRow(27, {
            raw: {
              original_conversion_status: 'approved',
              hold_kept_at: '2099-11-03T03:00:00.000Z',
              hold_kept_by: 'keeper@example.invalid',
            },
          }),
        ],
      }),
    },
  ],
  [
    '099b-a-stored-preview-whose-summary-is-not-an-object-reads-as-showing-the-row-not-kept',
    decide(heldId(9), 'keep', { reason: OTHER_NOTE }),
    {
      script: minting(),
      previews: [previewOf(heldId(9))],
      between: (db) =>
        db.update(
          AdminMoneyOperationPreview.name,
          {},
          {
            $set: { summary: 'replaced' },
          },
        ),
    },
  ],
  [
    '099c-a-stored-preview-whose-keep-part-is-not-an-object-reads-as-showing-the-row-not-kept',
    decide(heldId(9), 'keep', { reason: OTHER_NOTE }),
    {
      script: minting(),
      previews: [previewOf(heldId(9))],
      between: (db) =>
        db.update(
          AdminMoneyOperationPreview.name,
          {},
          {
            $set: { 'summary.keep': 'replaced' },
          },
        ),
    },
  ],
  [
    '100-the-same-request-id-again-replays-the-first-answer',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      applies: [decided(heldId(1), 'release')],
    },
  ],
  [
    '100b-the-same-request-id-replays-even-after-its-preview-ended',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      applies: [decided(heldId(1), 'release')],
      later: 16 * MINUTE_MS,
    },
  ],
  [
    '101-the-same-request-id-for-another-row-is-refused',
    decide(heldId(4), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      applies: [decided(heldId(1), 'release')],
    },
  ],
  [
    '102-the-same-request-id-from-another-admin-is-refused',
    decide(heldId(1), 'release'),
    {
      as: SECOND_ADMIN,
      script: releases(),
      previews: [previewOf(heldId(1))],
      applies: [decided(heldId(1), 'release')],
    },
  ],
  [
    '103-the-same-request-id-for-the-other-decision-is-refused',
    decide(heldId(1), 'keep'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      applies: [decided(heldId(1), 'release')],
    },
  ],
  [
    '103b-the-same-request-id-stored-for-another-kind-of-change-is-refused',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      applies: [decided(heldId(1), 'release')],
      between: (db) =>
        db.update(
          AdminMoneyOperation.name,
          {},
          {
            $set: { operation: 'held_conversion.keep' },
          },
        ),
    },
  ],
  [
    '104-request-id-of-a-run-still-running-is-in-progress',
    decide(heldId(1), 'release'),
    { runs: (now) => [ownRun('104', ago(now, 1), {})] },
  ],
  [
    '104b-a-request-id-reused-for-another-row-ends-none-of-its-stale-run',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [
        ownRun('104b', ago(now, 45), {
          lock_key: `held:${heldId(4)}`,
          params_key: `{"conversion_id":"${heldId(4)}","decision":"release"}`,
        }),
      ],
    },
  ],
  [
    '105-request-id-of-a-run-of-exactly-30-minutes-is-still-running',
    decide(heldId(1), 'release'),
    { runs: (now) => [ownRun('105', ago(now, 30), {})] },
  ],
  [
    '106-request-id-of-a-run-older-than-30-minutes-is-ended-and-failed-earlier',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [ownRun('106', new Date(ago(now, 30).getTime() - 1), {})],
    },
  ],
  [
    '106b-request-id-of-a-stale-run-ends-it-and-leaves-a-partner-refresh-inside-its-90-minutes-running',
    decide(heldId(1), 'release'),
    { runs: (now) => [ownRun('106b', staleSince(now)), refreshRun(now)] },
  ],
  [
    '106c-request-id-of-a-stale-run-answers-from-its-own-run-not-from-another-rows-run-stored-first',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [
        otherRowRun(4, ago(now, 120), {
          status: 'completed',
          finished_at: ago(now, 119),
          result: {
            released: true,
            conversion_id: heldId(4),
            restored_status: 'approved',
          },
        }),
        ownRun('106c', staleSince(now)),
      ],
    },
  ],
  [
    '106d-request-id-of-a-stale-run-that-finishes-just-before-it-is-ended-replays-the-finish',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [ownRun('106d', staleSince(now))],
      seam: finishesBeforeTheSweep(requestId('106d'), {
        result: {
          released: true,
          conversion_id: heldId(1),
          restored_status: 'approved',
        },
      }),
    },
  ],
  [
    '107-request-id-of-a-failed-run-failed-earlier',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [
        ownRun('107', ago(now, 5), {
          status: 'failed',
          error: 'mongo down',
          finished_at: ago(now, 4),
        }),
      ],
    },
  ],
  [
    '108-request-id-of-an-ended-run-that-finished-late-replays-its-late-answer',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [
        ownRun('108', ago(now, 40), {
          status: 'abandoned',
          error: 'lock expired',
          finished_at: ago(now, 10),
          late_outcome: {
            status: 'completed',
            result: {
              released: true,
              conversion_id: heldId(1),
              restored_status: 'approved',
            },
            finished_at: ago(now, 5),
          },
        }),
      ],
    },
  ],
  [
    '109-request-id-of-an-ended-run-with-no-late-answer-failed-earlier',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [
        ownRun('109', ago(now, 40), {
          status: 'abandoned',
          error: 'lock expired',
          finished_at: ago(now, 10),
        }),
      ],
    },
  ],
  [
    '110-request-id-of-an-ended-run-whose-late-answer-failed-failed-earlier',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [
        ownRun('110', ago(now, 40), {
          status: 'abandoned',
          finished_at: ago(now, 10),
          late_outcome: { status: 'failed', error: 'mongo down' },
        }),
      ],
    },
  ],
  [
    '111-request-id-of-a-refused-run-replays-the-refusal',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [
        ownRun('111', ago(now, 5), {
          status: 'refused',
          result: { released: false, reason: 'fx_pending' },
          finished_at: ago(now, 4),
        }),
      ],
    },
  ],
  [
    '111b-a-finished-run-with-no-stored-result-replays-only-its-status',
    decide(heldId(1), 'release'),
    {
      runs: (now) => [
        ownRun('111', ago(now, 5), {
          status: 'completed',
          finished_at: ago(now, 4),
        }),
      ],
    },
  ],
  [
    '112-no-preview-is-refused-and-no-run-is-started',
    decide(heldId(1), 'release'),
    { script: releases() },
  ],
  [
    '112b-a-request-refused-for-no-preview-ends-no-stale-run',
    decide(heldId(1), 'release'),
    { script: releases(), runs: (now) => [run(2, ago(now, 45), {})] },
  ],
  [
    '113-preview-of-another-kind-is-refused',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [
        {
          path: '/mycashback/preview',
          body: () => ({ account_id: a(1), user_id: p(19) }),
        },
      ],
    },
  ],
  [
    '113b-a-preview-stored-as-another-kind-is-refused',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      between: (db) =>
        db.update(
          AdminMoneyOperationPreview.name,
          {},
          {
            $set: { kind: 'mycashback.adjudicate' },
          },
        ),
    },
  ],
  [
    '114-preview-made-by-another-admin-is-refused',
    decide(heldId(1), 'release'),
    { script: releases(), previews: [previewOf(heldId(1), SECOND_ADMIN)] },
  ],
  [
    '115-preview-of-another-row-is-refused',
    decide(heldId(1), 'release'),
    { script: releases(), previews: [previewOf(heldId(4))] },
  ],
  [
    '115b-the-decide-takes-the-preview-its-token-names-after-another-rows-preview',
    (name) =>
      post('/held-conversions/decide', {
        conversion_id: heldId(1),
        decision: 'release',
        ...confirmed(name, 2),
      }),
    {
      script: releases(),
      previews: [previewOf(heldId(4)), previewOf(heldId(1))],
    },
  ],
  [
    '116-preview-at-the-end-of-its-15-minutes-is-refused',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      later: 15 * MINUTE_MS,
    },
  ],
  [
    '117-preview-a-millisecond-before-it-ends-is-taken',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      later: 15 * MINUTE_MS - 1,
    },
  ],
  [
    '118-row-that-changed-since-the-preview-is-stale-and-the-run-fails',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      between: (db) =>
        db.update(
          Conversion.name,
          { conversion_id: 9001 },
          { $set: { payout: 24.958 } },
        ),
    },
  ],
  [
    '119-another-admins-run-holding-the-lock-is-in-progress',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      runs: (now) => [run(2, ago(now, 2), { actor_id: 'another-admin' })],
    },
  ],
  [
    '120-a-lock-held-for-exactly-30-minutes-is-kept',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      runs: (now) => [run(2, ago(now, 30), {})],
    },
  ],
  [
    '121-a-lock-held-for-longer-than-30-minutes-is-ended-and-the-decide-runs',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      runs: (now) => [run(2, new Date(ago(now, 30).getTime() - 1), {})],
    },
  ],
  [
    '121b-a-twin-request-that-stored-the-same-request-id-first-is-replayed',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      beforeCreate: {
        model: AdminMoneyOperation.name,
        rival: (db) =>
          db.insert(AdminMoneyOperation.name, [
            run(3, STEP_CLOCK, {
              idempotency_key: requestId('121'),
              status: 'completed',
              result: {
                released: true,
                conversion_id: heldId(1),
                restored_status: 'approved',
              },
              finished_at: STEP_CLOCK,
            }),
          ]),
      },
    },
  ],
  [
    '121c-a-twin-request-that-stored-the-request-id-for-another-row-first-is-refused',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      beforeCreate: {
        model: AdminMoneyOperation.name,
        rival: (db) =>
          db.insert(AdminMoneyOperation.name, [
            run(3, STEP_CLOCK, {
              idempotency_key: requestId('121'),
              lock_key: `held:${heldId(4)}`,
              params_key: `{"conversion_id":"${heldId(4)}","decision":"release"}`,
            }),
          ]),
      },
    },
  ],
  [
    '121d-ending-this-rows-stale-lock-leaves-a-partner-refresh-inside-its-90-minutes-running',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      runs: (now) => [refreshRun(now), run(2, staleSince(now), {})],
    },
  ],
  [
    '121e-a-stale-holder-that-finishes-just-before-it-is-ended-keeps-its-finish',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      runs: (now) => [run(2, staleSince(now), {})],
      seam: finishesBeforeTheSweep('recorded-request-seeded-2'),
    },
  ],
  [
    '121f-a-refused-run-of-this-row-stored-first-does-not-hide-its-stale-holder',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      runs: (now) => [
        run(4, ago(now, 120), {
          status: 'refused',
          result: { released: false, reason: 'fx_pending' },
          finished_at: ago(now, 119),
        }),
        run(2, staleSince(now), {}),
      ],
    },
  ],
  [
    '122-a-lock-on-another-row-is-not-touched',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      runs: (now) => [
        run(2, ago(now, 45), {
          lock_key: `held:${heldId(4)}`,
          params_key: `{"conversion_id":"${heldId(4)}","decision":"release"}`,
        }),
      ],
    },
  ],
  [
    '123-confirm-false-is-refused',
    decide(heldId(1), 'release', { confirm: false }),
  ],
  [
    '124-reason-under-10-characters-is-refused',
    decide(heldId(1), 'release', { reason: 'Too short' }),
  ],
  [
    '125-reason-padded-to-10-characters-with-spaces-is-counted-trimmed',
    decide(heldId(1), 'release', { reason: '   Checked   ' }),
  ],
  [
    '126-preview-token-outside-its-pattern-is-refused',
    decide(heldId(1), 'release', { preview_token: 'not a token at all!' }),
  ],
  [
    '127-request-id-under-16-characters-is-refused',
    decide(heldId(1), 'release', { idempotency_key: 'short-request' }),
  ],
  [
    '128-decision-of-another-word-is-refused',
    decide(heldId(1), 'release', { decision: 'undo' }),
  ],
  [
    '129-run-record-that-cannot-be-written-answers-500-and-nothing-runs',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      fail: [reject(AdminMoneyOperation.name, 'create', 1)],
    },
  ],
  [
    '130-finish-that-cannot-be-written-leaves-the-released-row-marked-failed',
    decide(heldId(1), 'release'),
    {
      script: releases(),
      previews: [previewOf(heldId(1))],
      fail: [read(AdminMoneyOperation.name, 'updateOne', 1)],
    },
  ],
  [
    '131-run-ended-while-it-ran-keeps-its-outcome-beside-the-end-and-logs-it',
    decide(heldId(1), 'release'),
    {
      script: releases({
        duringRelease: () =>
          heldDb().update(
            AdminMoneyOperation.name,
            { idempotency_key: requestId('131') },
            {
              $set: {
                status: 'abandoned',
                finished_at: STEP_CLOCK,
                error: 'lock expired',
              },
            },
          ),
      }),
      previews: [previewOf(heldId(1))],
    },
  ],
  [
    '131b-a-late-finish-is-kept-on-its-own-ended-run-not-on-another-rows-ended-run-stored-first',
    decide(heldId(1), 'release'),
    {
      script: releases({
        duringRelease: () =>
          heldDb().update(
            AdminMoneyOperation.name,
            { idempotency_key: requestId('131b') },
            {
              $set: {
                status: 'abandoned',
                finished_at: new Date(),
                error: 'lock expired',
              },
            },
          ),
      }),
      previews: [previewOf(heldId(1))],
      runs: (now) => [
        otherRowRun(4, ago(now, 200), {
          status: 'abandoned',
          error: 'lock expired',
          finished_at: ago(now, 100),
        }),
      ],
    },
  ],
  [
    '132-request-id-read-fails',
    decide(heldId(1), 'release'),
    {
      previews: [previewOf(heldId(1))],
      fail: [read(AdminMoneyOperation.name, 'findOne', 1)],
    },
  ],
  [
    '133-preview-read-fails',
    decide(heldId(1), 'release'),
    {
      previews: [previewOf(heldId(1))],
      fail: [read(AdminMoneyOperationPreview.name, 'findOne', 1)],
    },
  ],
  [
    '134-ending-a-stale-lock-fails',
    decide(heldId(1), 'release'),
    {
      previews: [previewOf(heldId(1))],
      runs: (now) => [run(2, ago(now, 45), {})],
      fail: [read(AdminMoneyOperation.name, 'updateMany', 1)],
    },
  ],
  [
    '135-country-team-is-refused-the-decide',
    decide(heldId(1), 'release'),
    { as: COUNTRY('TH') },
  ],
  [
    '136-support-is-refused-the-decide',
    decide(heldId(1), 'release'),
    { as: { role: 'support' } },
  ],
  [
    '137-custom-role-with-conversion-manage-decides',
    decide(heldId(1), 'release'),
    {
      as: CUSTOM('conversion:manage'),
      script: releases(),
      previews: [previewOf(heldId(1))],
    },
  ],
  [
    '138-custom-role-without-conversion-manage-is-refused',
    decide(heldId(1), 'release'),
    { as: CUSTOM('withdraw:approve') },
  ],
  [
    '139-admin-with-no-identity-is-refused-before-anything-is-read',
    decide(heldId(1), 'release'),
    { as: { sub: undefined } },
  ],
];

// ---------------------------------------------------------------------------
// Unclaimed: held untagged orders and their claims
// ---------------------------------------------------------------------------

/** `n` open claims nobody else reads: guests' claims on order numbers of their own. */
const openClaims = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    _id: fixedId(0x2a, i + 1),
    user_id: p(19),
    order_id: `6405999${String(i).padStart(9, '0')}`,
    status: 'pending',
    createdAt: at('11-11T03:00'),
    updatedAt: at('11-11T03:00'),
  }));

const UNCLAIMED_STEPS: Step[] = [
  [
    '140-viewer-lists-the-unclaimed-orders-with-their-claims',
    get('/unclaimed'),
    { as: { role: 'viewer' } },
  ],
  ['141-second-page-of-five', get('/unclaimed?page=2&limit=5')],
  [
    '142-page-whose-rows-name-no-order-number-reads-no-claim',
    get('/unclaimed?page=1&limit=2'),
  ],
  [
    '143-page-past-the-last-is-empty-and-keeps-the-total',
    get('/unclaimed?page=2'),
  ],
  [
    '144-claim-read-that-fails-marks-the-claims-unreadable',
    get('/unclaimed'),
    { fail: [read(MissionOrder.name, 'find', 1)] },
  ],
  [
    '145-more-open-claims-than-the-cap-are-not-read-at-all',
    get('/unclaimed'),
    { extra: () => ({ claims: openClaims(4991) }) },
  ],
  [
    '146-exactly-the-cap-of-open-claims-is-read',
    get('/unclaimed'),
    { extra: () => ({ claims: openClaims(4990) }) },
  ],
  [
    '147-order-count-fails',
    get('/unclaimed'),
    { fail: [read(Conversion.name, 'countDocuments', 1)] },
  ],
  [
    '148-order-read-fails',
    get('/unclaimed'),
    { fail: [read(Conversion.name, 'find', 1)] },
  ],
  ['149-limit-of-100-is-taken', get('/unclaimed?limit=100')],
  ['150-limit-of-101-is-refused', get('/unclaimed?limit=101')],
  ['151-limit-of-0-is-refused', get('/unclaimed?limit=0')],
  ['152-page-of-1000-is-taken-and-empty', get('/unclaimed?page=1000')],
  ['153-page-of-1001-is-refused', get('/unclaimed?page=1001')],
  ['154-page-of-0-is-refused', get('/unclaimed?page=0')],
  ['155-page-that-is-not-a-number-is-refused', get('/unclaimed?page=two')],
  ['156-another-query-key-is-refused', get('/unclaimed?market=TH')],
  [
    '157-country-team-is-refused-the-list',
    get('/unclaimed'),
    { as: COUNTRY('TH') },
  ],
  [
    '158-custom-role-is-refused-the-list',
    get('/unclaimed'),
    { as: CUSTOM('conversion:manage') },
  ],
];

// ---------------------------------------------------------------------------
// Claim-attach: preview and apply
// ---------------------------------------------------------------------------

const ATTACH_BEFORE: Row = {
  conversion_status: 'quarantined',
  flag_reason: 'unattributed_manual_link',
  flagged: false,
  user_id: null,
  attribution_source: null,
  market: 'TH',
};
const attachAfter = (userId: string): Row => ({
  conversion_status: 'approved',
  flag_reason: null,
  flagged: false,
  user_id: userId,
  attribution_source: 'claim_attach',
  market: 'TH',
});

/** What the ingest's preview stand-in answers for an attachable row. */
function attachable(
  n: number,
  userId: string,
  extra: { payout?: unknown; stateHash?: string } = {},
): Row {
  return {
    attachable: true,
    conversion_id: unclaimedId(n),
    user_id: userId,
    restored_status: 'approved',
    evidence: {
      offer_id: 301,
      offer_name: 'Synthetic Shop 301',
      currency: 'THB',
      sale_amount: 1000,
      payout: extra.payout ?? 97.87,
      datetime_conversion: at('11-05T06:00'),
      merchant_order_refs: [orderNumber(n)],
    },
    state_hash: extra.stateHash ?? 'stand-in-row-state-a',
    before: ATTACH_BEFORE,
    after: attachAfter(userId),
  };
}
const attaching = (
  n: number,
  userId: string,
  apply: Partial<NonNullable<OutsideScript['attach']>> = {},
): OutsideScript => ({
  attachPreview: attachable(n, userId),
  attach: {
    stateHash: 'stand-in-row-state-a',
    change: { before: ATTACH_BEFORE, after: attachAfter(userId) },
    ...apply,
  },
});

const attachBody = (n: number, userId: string, order = orderNumber(n)) => ({
  conversion_id: unclaimedId(n),
  user_id: userId,
  order_id: order,
});
const attachPreview = (n: number, userId: string, extra: Row = {}) =>
  post('/claim-attach/preview', { ...attachBody(n, userId), ...extra });
const attachPreviewOf = (n: number, userId: string, as?: Row): Setup => ({
  path: '/claim-attach/preview',
  body: () => attachBody(n, userId),
  ...(as ? { as } : {}),
});
const attach =
  (n: number, userId: string, extra: Row = {}) =>
  (name: string): RecordedRequest =>
    post('/claim-attach', {
      ...attachBody(n, userId),
      ...confirmed(name),
      ...extra,
    });
const attached = (n: number, userId: string): Setup => ({
  path: '/claim-attach',
  body: (name) => ({ ...attachBody(n, userId), ...confirmed(name) }),
});

const CLAIM_ATTACH_PREVIEW_STEPS: Step[] = [
  [
    '170-approver-previews-attaching-the-member-who-claimed-the-order',
    attachPreview(1, p(6)),
    { as: { role: 'approver' }, script: attaching(1, p(6)) },
  ],
  [
    '171-the-ingest-refusal-is-the-answer-and-nothing-is-saved',
    attachPreview(1, p(6)),
    {
      script: {
        attachPreview: {
          attachable: false,
          conversion_id: unclaimedId(1),
          reason: 'already_attributed',
          user_id: p(9),
          restored_status: 'approved',
        },
      },
    },
  ],
  [
    '171b-an-ingest-refusal-with-no-member-or-status-says-only-the-reason',
    attachPreview(1, p(6)),
    {
      script: {
        attachPreview: {
          attachable: false,
          conversion_id: unclaimedId(1),
          reason: 'lifecycle_rejected',
        },
      },
    },
  ],
  [
    '172-the-ingest-not-finding-the-row-answers-404',
    attachPreview(1, p(6)),
    {
      script: {
        attachPreview: {
          attachable: false,
          conversion_id: unclaimedId(1),
          reason: 'not_found',
        },
      },
    },
  ],
  [
    '173-the-ingest-not-finding-the-member-answers-404',
    attachPreview(1, p(6)),
    {
      script: {
        attachPreview: {
          attachable: false,
          conversion_id: unclaimedId(1),
          reason: 'user_not_found',
        },
      },
    },
  ],
  [
    '174-row-of-another-network-is-not-found-by-the-claim-fence',
    attachPreview(4, p(6)),
    { script: attaching(4, p(6)) },
  ],
  [
    '175-row-with-no-order-number-is-refused',
    attachPreview(3, p(6)),
    { script: attaching(3, p(6)) },
  ],
  [
    '176-order-number-not-on-the-order-is-refused',
    attachPreview(1, p(6), { order_id: orderNumber(5) }),
    { script: attaching(1, p(6)) },
  ],
  [
    '177-claims-that-cannot-be-read-refuse-and-are-logged',
    attachPreview(1, p(6)),
    {
      script: attaching(1, p(6)),
      fail: [read(MissionOrder.name, 'find', 1)],
    },
  ],
  [
    '178-two-members-claiming-the-order-refuse',
    attachPreview(2, p(6)),
    { script: attaching(2, p(6)) },
  ],
  [
    '179-order-claimed-by-another-member-is-refused',
    attachPreview(1, p(7)),
    { script: attaching(1, p(7)) },
  ],
  [
    '180-order-no-member-claimed-is-refused-to-an-approver',
    attachPreview(12, p(19)),
    { as: { role: 'approver' }, script: attaching(12, p(19)) },
  ],
  [
    '181-super-admin-previews-an-order-no-member-claimed',
    attachPreview(12, p(19)),
    { script: attaching(12, p(19)) },
  ],
  [
    '182-legacy-row-with-no-source-is-found-and-a-claim-stored-as-rejected-in-another-spelling-counts',
    attachPreview(8, p(7)),
    { script: attaching(8, p(7)) },
  ],
  [
    '183-member-id-in-capitals-is-read-in-lower-case',
    attachPreview(1, p(6).toUpperCase()),
    { script: attaching(1, p(6)) },
  ],
  [
    '184-order-number-with-spaces-around-it-is-read-trimmed',
    attachPreview(1, p(6), { order_id: `  ${orderNumber(1)}  ` }),
    { script: attaching(1, p(6)) },
  ],
  [
    '185-conversion-id-that-is-not-digits-is-refused',
    attachPreview(1, p(6), { conversion_id: '9101a' }),
  ],
  [
    '186-member-id-that-is-not-24-hex-is-refused',
    attachPreview(1, p(6).slice(1)),
  ],
  [
    '187-order-number-with-a-space-inside-is-refused',
    attachPreview(1, p(6), { order_id: '6405 0001' }),
  ],
  [
    '188-order-number-of-121-characters-is-refused',
    attachPreview(1, p(6), { order_id: '6'.repeat(121) }),
  ],
  ['189-another-body-key-is-refused', attachPreview(1, p(6), { market: 'TH' })],
  [
    '190-preview-of-a-row-whose-payout-is-not-a-plain-decimal-fails',
    attachPreview(9, p(19)),
    {
      script: {
        attachPreview: attachable(9, p(19), { payout: '12,50' }),
      },
      extra: () => ({
        claims: [
          {
            _id: fixedId(0x2a, 9),
            user_id: p(19),
            order_id: orderNumber(9),
            status: 'pending',
            createdAt: at('11-11T03:00'),
            updatedAt: at('11-11T03:00'),
          },
        ],
      }),
    },
  ],
  [
    '191-country-team-is-refused-the-preview',
    attachPreview(1, p(6)),
    { as: COUNTRY('TH') },
  ],
  [
    '192-support-is-refused-the-preview',
    attachPreview(1, p(6)),
    { as: { role: 'support' } },
  ],
  [
    '193-custom-role-with-conversion-manage-previews',
    attachPreview(1, p(6)),
    { as: CUSTOM('conversion:manage'), script: attaching(1, p(6)) },
  ],
  [
    '194-admin-with-no-identity-is-refused-before-anything-is-read',
    attachPreview(1, p(6)),
    { as: { sub: undefined } },
  ],
  [
    '195-claim-fence-row-read-fails',
    attachPreview(1, p(6)),
    {
      script: attaching(1, p(6)),
      fail: [read(Conversion.name, 'findOne', 1)],
    },
  ],
  [
    '196-preview-write-fails',
    attachPreview(1, p(6)),
    {
      script: attaching(1, p(6)),
      fail: [reject(AdminMoneyOperationPreview.name, 'create', 1)],
    },
  ],
];

/** A claim on order 1 by `userId`, filed after every seeded claim. */
const lateClaim = (userId: string): Row => ({
  _id: fixedId(0x2a, 1),
  user_id: userId,
  order_id: orderNumber(1),
  status: 'pending',
  createdAt: at('11-14T03:00'),
  updatedAt: at('11-14T03:00'),
});

const CLAIM_ATTACH_STEPS: Step[] = [
  [
    '210-attach-after-the-preview-writes-its-entry-in-the-attachs-transaction',
    attach(1, p(6)),
    {
      as: { role: 'approver' },
      script: attaching(1, p(6)),
      previews: [attachPreviewOf(1, p(6))],
    },
  ],
  [
    '211-a-claim-another-member-filed-since-the-preview-refuses-and-is-recorded',
    attach(1, p(6)),
    {
      script: attaching(1, p(6)),
      previews: [attachPreviewOf(1, p(6))],
      between: (db) => db.insert(MissionOrder.name, [lateClaim(p(7))]),
    },
  ],
  [
    '212-a-claim-of-the-same-member-filed-since-the-preview-is-stale',
    attach(1, p(6)),
    {
      script: attaching(1, p(6)),
      previews: [attachPreviewOf(1, p(6))],
      between: (db) => db.insert(MissionOrder.name, [lateClaim(p(6))]),
    },
  ],
  [
    '213-the-row-changed-since-the-preview-is-stale',
    attach(1, p(6)),
    {
      script: attaching(1, p(6), { stateHash: 'stand-in-row-state-b' }),
      previews: [attachPreviewOf(1, p(6))],
    },
  ],
  [
    '214-the-ingest-refusal-at-apply-is-recorded-as-refused',
    attach(1, p(6)),
    {
      script: attaching(1, p(6), { refusal: { reason: 'user_disabled' } }),
      previews: [attachPreviewOf(1, p(6))],
    },
  ],
  [
    '215-the-ingest-refusal-names-the-member-the-row-already-has',
    attach(1, p(6)),
    {
      script: attaching(1, p(6), {
        refusal: { reason: 'already_attributed', user_id: p(9) },
      }),
      previews: [attachPreviewOf(1, p(6))],
    },
  ],
  [
    '216-the-ingest-not-finding-the-row-at-apply-answers-404',
    attach(1, p(6)),
    {
      script: attaching(1, p(6), { refusal: { reason: 'not_found' } }),
      previews: [attachPreviewOf(1, p(6))],
    },
  ],
  [
    '217-the-ingest-not-finding-the-member-at-apply-answers-404',
    attach(1, p(6)),
    {
      script: attaching(1, p(6), { refusal: { reason: 'user_not_found' } }),
      previews: [attachPreviewOf(1, p(6))],
    },
  ],
  [
    '218-claims-withdrawn-since-the-preview-leave-no-claim-and-an-approver-is-refused',
    attach(1, p(6)),
    {
      as: { role: 'approver' },
      script: attaching(1, p(6)),
      previews: [attachPreviewOf(1, p(6))],
      between: (db) =>
        db.update(
          MissionOrder.name,
          { _id: { $in: [claim(1), claim(5)] } },
          { $set: { status: 'rejected' } },
        ),
    },
  ],
  [
    '219-audit-entry-that-cannot-be-written-rolls-the-attach-back',
    attach(1, p(6)),
    {
      script: attaching(1, p(6)),
      previews: [attachPreviewOf(1, p(6))],
      fail: [entryFails()],
    },
  ],
  [
    '220-refusal-entry-that-cannot-be-written-fails-the-run',
    attach(1, p(6)),
    {
      script: attaching(1, p(6)),
      previews: [attachPreviewOf(1, p(6))],
      between: (db) => db.insert(MissionOrder.name, [lateClaim(p(7))]),
      fail: [entryFails()],
    },
  ],
  [
    '221-entry-of-an-ingest-refusal-that-cannot-be-written-fails-the-run',
    attach(1, p(6)),
    {
      script: attaching(1, p(6), { refusal: { reason: 'user_disabled' } }),
      previews: [attachPreviewOf(1, p(6))],
      fail: [entryFails()],
    },
  ],
  [
    '222-the-same-request-id-again-replays-the-attach',
    attach(1, p(6)),
    {
      script: attaching(1, p(6)),
      previews: [attachPreviewOf(1, p(6))],
      applies: [attached(1, p(6))],
    },
  ],
  [
    '223-claim-fence-row-read-at-apply-fails',
    attach(1, p(6)),
    {
      script: attaching(1, p(6)),
      previews: [attachPreviewOf(1, p(6))],
      fail: [read(Conversion.name, 'findOne', 1)],
    },
  ],
  [
    '223b-claims-that-cannot-be-read-at-apply-refuse-with-no-claim-ids',
    attach(1, p(6)),
    {
      script: attaching(1, p(6)),
      previews: [attachPreviewOf(1, p(6))],
      fail: [read(MissionOrder.name, 'find', 1)],
    },
  ],
  [
    '223c-an-attach-the-ingest-had-already-made-answers-without-before-and-after',
    attach(1, p(6)),
    {
      script: attaching(1, p(6), { alreadyApplied: true }),
      previews: [attachPreviewOf(1, p(6))],
    },
  ],
  [
    '224-country-team-is-refused-the-attach',
    attach(1, p(6)),
    { as: COUNTRY('TH') },
  ],
  [
    '225-viewer-is-refused-the-attach',
    attach(1, p(6)),
    { as: { role: 'viewer' } },
  ],
  [
    '226-reason-under-10-characters-is-refused',
    attach(1, p(6), { reason: 'Too short' }),
  ],
];

// ---------------------------------------------------------------------------
// MyCashback: stranded accounts, preview and adjudicate
// ---------------------------------------------------------------------------

const stranded = (q?: string) =>
  get(
    q === undefined
      ? '/mycashback/stranded'
      : `/mycashback/stranded?q=${encodeURIComponent(q)}`,
  );

/** Funded accounts nobody holds, beyond the seed's three. */
const fundedAccounts = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    _id: account(300 + i),
    buyerId: `tmn.0800009${String(i).padStart(3, '0')}`,
    balance: [{ amount: 0.019, currency: 'THB' }],
  }));

const STRANDED_STEPS: Step[] = [
  [
    '250-approver-lists-the-funded-accounts-nobody-holds',
    stranded(),
    { as: { role: 'approver' } },
  ],
  [
    '251-search-by-an-account-id-in-capitals-finds-it-and-is-logged',
    stranded(a(1).toUpperCase()),
  ],
  [
    '252-search-by-an-email-in-another-case-finds-it',
    stranded('buyer.six@EXAMPLE.invalid'),
  ],
  ['253-search-by-a-buyer-id-finds-it-as-stored', stranded('tmn.0800000107')],
  ['254-buyer-id-in-capitals-finds-nothing', stranded('TMN.0800000107')],
  [
    '255-search-by-a-phone-in-plus-66-form-finds-the-zero-form',
    stranded('+66800000101'),
  ],
  [
    '256-search-by-a-phone-with-a-zero-finds-the-plus-66-form',
    stranded('0800000106'),
  ],
  [
    '257-search-with-dashes-and-spaces-reads-the-digits',
    stranded('080-000 0101'),
  ],
  ['258-blank-search-is-no-search-and-is-not-logged', stranded('   ')],
  [
    '259-search-that-finds-nothing-is-logged-with-no-account',
    stranded('0800000199'),
  ],
  ['260-search-for-an-account-somebody-holds-finds-nothing', stranded(a(2))],
  [
    '261-search-for-an-account-with-a-negative-total-finds-nothing',
    stranded(a(5)),
  ],
  [
    '262-list-of-201-funded-accounts-is-cut-at-200',
    stranded(),
    { extra: () => ({ accounts: fundedAccounts(198) }) },
  ],
  [
    '263-list-of-exactly-200-funded-accounts-is-not-cut',
    stranded(),
    { extra: () => ({ accounts: fundedAccounts(197) }) },
  ],
  [
    '264-access-log-write-fails-and-the-search-fails',
    stranded(a(1)),
    { fail: [entryFails()] },
  ],
  [
    '265-account-read-fails',
    stranded(),
    { fail: [read(UserMyCashback.name, 'aggregate', 1)] },
  ],
  [
    '266-search-of-the-longest-length-is-taken',
    stranded('x'.repeat(ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH)),
  ],
  [
    '267-search-one-character-longer-is-refused',
    stranded('x'.repeat(ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH + 1)),
  ],
  ['268-two-searches-are-refused', get('/mycashback/stranded?q=a&q=b')],
  ['269-another-query-key-is-refused', get('/mycashback/stranded?page=2')],
  ['270-country-team-is-refused-the-list', stranded(), { as: COUNTRY('TH') }],
  ['271-viewer-is-refused-the-list', stranded(), { as: { role: 'viewer' } }],
  [
    '272-custom-role-with-withdraw-approve-lists',
    stranded(),
    { as: CUSTOM('withdraw:approve') },
  ],
  [
    '273-custom-role-without-withdraw-approve-is-refused',
    stranded(),
    { as: CUSTOM('conversion:manage') },
  ],
  [
    '274-admin-with-no-identity-is-refused-by-the-access-log-of-a-search',
    stranded(a(1)),
    { as: { sub: undefined } },
  ],
];

const contest = (accountId: string, userId?: string, extra: Row = {}) =>
  post('/mycashback/preview', {
    account_id: accountId,
    ...(userId === undefined ? {} : { user_id: userId }),
    ...extra,
  });

/**
 * A withdrawal of `status` that drew account 7, made by member `n` (an id of
 * the withdrawals' own group, past the seeded 1 to 5). The seed's settled
 * rows are all `paid`; one row per other reserved status names its own
 * member, so each status of the settled read has a row of its own.
 */
const settledBy = (n: number, status: string): Row => ({
  _id: fixedId(0x25, n),
  user_id: person(n),
  status,
  amount_net: 24.951,
  currency: 'THB',
  mycashback_id: [account(7)],
  createdAt: at('10-10T03:00'),
});

const MYCASHBACK_PREVIEW_STEPS: Step[] = [
  [
    '290-preview-of-an-account-lists-who-matches-it-and-saves-nothing',
    contest(a(1)),
    { as: { role: 'approver' } },
  ],
  [
    '291-preview-for-a-member-who-matches-nothing-is-saved-with-a-contested-warning',
    contest(a(1), p(19)),
  ],
  [
    '292-preview-for-a-member-who-matches-the-account-warns-of-the-other-two',
    contest(a(1), p(11)),
  ],
  [
    '293-member-who-already-holds-a-link-is-refused-in-the-summary',
    contest(a(1), p(18)),
  ],
  [
    '294-account-somebody-holds-is-refused-in-the-summary',
    contest(a(2), p(19)),
  ],
  [
    '295-settled-withdrawals-naming-another-member-refuse',
    contest(a(7), p(19)),
  ],
  [
    '295b-settled-withdrawals-of-each-other-reserved-status-name-their-members',
    contest(a(7), p(19)),
    {
      extra: () => ({
        withdrawals: [
          settledBy(11, 'approved'),
          settledBy(12, 'completed'),
          settledBy(13, 'pending'),
          settledBy(14, 'awaiting_payout_details'),
        ],
      }),
    },
  ],
  [
    '296-settled-withdrawals-naming-the-member-support-them',
    contest(a(7), p(15)),
  ],
  [
    '297-settled-withdrawals-naming-an-erased-member-say-so',
    contest(a(6), p(19)),
  ],
  ['298-erased-member-is-refused-with-409', contest(a(1), p(16))],
  [
    '299-member-who-asked-for-deletion-is-refused-with-400',
    contest(a(1), p(17)),
  ],
  [
    '300-member-no-account-holds-is-not-found',
    contest(a(1), person(99).toHexString()),
  ],
  ['301-account-no-row-holds-is-not-found', contest(account(99).toHexString())],
  [
    '302-apply-enabled-follows-the-switch-set-to-true',
    contest(a(1), p(19)),
    { env: ON },
  ],
  ['303-member-with-an-empty-link-list-is-a-clean-pick', contest(a(1), p(20))],
  [
    '303b-preview-of-an-account-with-no-buyer-id-and-odd-entries',
    contest(a(10)),
  ],
  ['303c-preview-of-an-account-whose-balance-is-not-a-list', contest(a(11))],
  ['304-account-id-that-is-not-24-hex-is-refused', contest(a(1).slice(1))],
  [
    '305-member-id-that-is-not-24-hex-is-refused',
    contest(a(1), 'not-a-member-id'),
  ],
  ['306-another-body-key-is-refused', contest(a(1), p(19), { market: 'TH' })],
  [
    '307-country-team-is-refused-the-preview',
    contest(a(1)),
    { as: COUNTRY('TH') },
  ],
  [
    '308-viewer-is-refused-the-preview',
    contest(a(1)),
    { as: { role: 'viewer' } },
  ],
  [
    '309-admin-with-no-identity-is-refused-before-anything-is-read',
    contest(a(1)),
    { as: { sub: undefined } },
  ],
  [
    '310-account-read-fails',
    contest(a(1), p(19)),
    { fail: [read(UserMyCashback.name, 'findById', 1)] },
  ],
  [
    '311-owner-read-fails',
    contest(a(1), p(19)),
    { fail: [read(User.name, 'findOne', 1)] },
  ],
  [
    '312-read-of-the-members-matching-the-account-fails',
    contest(a(1), p(19)),
    { fail: [read(User.name, 'find', 1)] },
  ],
  [
    '313-settled-withdrawal-read-fails',
    contest(a(1), p(19)),
    { fail: [read(Withdraw.name, 'aggregate', 1)] },
  ],
  [
    '314-read-of-the-erased-settled-members-fails',
    contest(a(7), p(15)),
    { fail: [read(User.name, 'find', 1)] },
  ],
  [
    '315-read-of-the-members-named-fails',
    contest(a(1), p(19)),
    { fail: [read(User.name, 'find', 2)] },
  ],
  [
    '316-preview-write-fails',
    contest(a(1), p(19)),
    { fail: [reject(AdminMoneyOperationPreview.name, 'create', 1)] },
  ],
];

const contestOf = (accountId: string, userId: string): Setup => ({
  path: '/mycashback/preview',
  body: () => ({ account_id: accountId, user_id: userId }),
});
const adjudicate =
  (accountId: string, userId: string, extra: Row = {}) =>
  (name: string): RecordedRequest =>
    post('/mycashback/adjudicate', {
      account_id: accountId,
      user_id: userId,
      ...confirmed(name),
      ...extra,
    });
const adjudicated = (accountId: string, userId: string): Setup => ({
  path: '/mycashback/adjudicate',
  body: (name) => ({
    account_id: accountId,
    user_id: userId,
    ...confirmed(name),
  }),
});

const ADJUDICATE_STEPS: Step[] = [
  [
    '330-switch-off-refuses-before-anything-is-read',
    adjudicate(a(1), p(19)),
    { previews: [contestOf(a(1), p(19))] },
  ],
  [
    '331-switch-set-to-true-in-capitals-is-off',
    adjudicate(a(1), p(19)),
    { env: { [SWITCH]: 'TRUE' }, previews: [contestOf(a(1), p(19))] },
  ],
  [
    '332-link-is-written-with-its-entry-in-one-transaction',
    adjudicate(a(1), p(19)),
    { env: ON, as: { role: 'approver' }, previews: [contestOf(a(1), p(19))] },
  ],
  [
    '333-member-with-an-empty-link-list-gets-the-link',
    adjudicate(a(1), p(20)),
    { env: ON, previews: [contestOf(a(1), p(20))] },
  ],
  [
    '334-member-who-gained-a-link-between-the-read-and-the-write-is-refused',
    adjudicate(a(1), p(19)),
    {
      env: ON,
      previews: [contestOf(a(1), p(19))],
      seam: {
        model: User.name,
        method: 'updateOne',
        nth: 1,
        rival: (db) =>
          db.update(
            User.name,
            { _id: person(19) },
            { $set: { mycashback_linked_ids: [account(8)] } },
          ),
      },
    },
  ],
  [
    '335-another-member-taking-the-account-at-the-same-moment-is-refused',
    adjudicate(a(1), p(19)),
    {
      env: ON,
      previews: [contestOf(a(1), p(19))],
      seam: {
        model: User.name,
        method: 'updateOne',
        nth: 1,
        rival: (db) =>
          db.update(
            User.name,
            { _id: person(15) },
            { $set: { mycashback_linked_ids: [account(1)] } },
          ),
      },
    },
  ],
  [
    '336-member-who-asked-for-deletion-since-the-read-is-refused-with-400',
    adjudicate(a(1), p(19)),
    {
      env: ON,
      previews: [contestOf(a(1), p(19))],
      seam: {
        model: User.name,
        method: 'updateOne',
        nth: 1,
        rival: (db) =>
          db.update(
            User.name,
            { _id: person(19) },
            { $set: { deletion_requested_at: at('11-14T03:00') } },
          ),
      },
    },
  ],
  [
    '337-member-erased-since-the-read-is-refused-with-409',
    adjudicate(a(1), p(19)),
    {
      env: ON,
      previews: [contestOf(a(1), p(19))],
      seam: {
        model: User.name,
        method: 'updateOne',
        nth: 1,
        rival: (db) =>
          db.update(
            User.name,
            { _id: person(19) },
            { $set: { anonymized_at: at('11-14T03:00') } },
          ),
      },
    },
  ],
  [
    '338-member-gone-at-apply-is-not-found-and-the-run-fails',
    adjudicate(a(1), p(19)),
    {
      env: ON,
      previews: [contestOf(a(1), p(19))],
      between: (db) => db.remove(User.name, { _id: person(19) }),
    },
  ],
  [
    '339-a-member-matching-the-account-since-the-preview-makes-it-stale',
    adjudicate(a(1), p(19)),
    {
      env: ON,
      previews: [contestOf(a(1), p(19))],
      between: (db) =>
        db.update(
          User.name,
          { _id: person(18) },
          { $set: { mobile: '+66800000101' } },
        ),
    },
  ],
  [
    '340-entry-that-cannot-be-written-rolls-the-link-back',
    adjudicate(a(1), p(19)),
    {
      env: ON,
      previews: [contestOf(a(1), p(19))],
      fail: [entryFails()],
    },
  ],
  [
    '341-link-write-fails',
    adjudicate(a(1), p(19)),
    {
      env: ON,
      previews: [contestOf(a(1), p(19))],
      fail: [read(User.name, 'updateOne', 1)],
    },
  ],
  [
    '342-the-same-request-id-again-replays-the-link',
    adjudicate(a(1), p(19)),
    {
      env: ON,
      previews: [contestOf(a(1), p(19))],
      applies: [adjudicated(a(1), p(19))],
    },
  ],
  [
    '343-preview-of-another-account-is-refused',
    adjudicate(a(6), p(19)),
    { env: ON, previews: [contestOf(a(1), p(19))] },
  ],
  [
    '344-member-id-that-is-not-24-hex-is-refused',
    adjudicate(a(1), 'not-a-member-id'),
    { env: ON },
  ],
  [
    '345-country-team-is-refused-the-link',
    adjudicate(a(1), p(19)),
    { env: ON, as: COUNTRY('TH') },
  ],
  [
    '346-viewer-is-refused-the-link',
    adjudicate(a(1), p(19)),
    { env: ON, as: { role: 'viewer' } },
  ],
  [
    '347-admin-with-no-identity-is-refused-before-anything-is-read',
    adjudicate(a(1), p(19)),
    { env: ON, as: { sub: undefined } },
  ],
];

const STEPS: Step[] = [
  ...HELD_LIST_STEPS,
  ...HELD_PREVIEW_STEPS,
  ...HELD_DECIDE_STEPS,
  ...RUN_APPLY_STEPS,
  ...UNCLAIMED_STEPS,
  ...CLAIM_ATTACH_PREVIEW_STEPS,
  ...CLAIM_ATTACH_STEPS,
  ...STRANDED_STEPS,
  ...MYCASHBACK_PREVIEW_STEPS,
  ...ADJUDICATE_STEPS,
];

/** The second connection's rows, for a stand-in's own writer. */
let heldDb: () => Db = () => {
  throw new Error('The app has not booted.');
};

describeLocalMongo(
  'admin money operations, recorded responses (#6405 Part 1)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    const caller: Row = structuredClone(RECORDING_ADMIN);
    const sideConnection = (): Connection => side;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const SEEDS: Record<SeedName, { model: string; rows: Row[] }> = {
      conversions: { model: Conversion.name, rows: CONVERSIONS },
      users: { model: User.name, rows: PEOPLE },
      links: { model: Deeplink.name, rows: LINKS },
      offers: { model: Offer.name, rows: OFFERS },
      claims: { model: MissionOrder.name, rows: CLAIMS },
      accounts: { model: UserMyCashback.name, rows: ACCOUNTS },
      withdrawals: { model: Withdraw.name, rows: WITHDRAWALS },
    };
    const RUNS = AdminMoneyOperation.name;
    const PREVIEWS = AdminMoneyOperationPreview.name;
    const touched = () => [
      ...Object.values(SEEDS).map((seed) => collectionOf(seed.model)),
      collectionOf(RUNS),
      collectionOf(PREVIEWS),
      STAND_IN_WRITES,
    ];
    const activity = () => collectionOf(AdminActivityEvent.name);
    const commands = wireCommands(
      () => connection(),
      () => [...touched(), activity()],
    );

    const { replay, connection, server } = useAdminSlice(
      'admin-money-operations',
      baseMongoUri!,
      {
        module: MoneyOperationsRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true },
        // Off for every step that does not say otherwise.
        env: {
          [SWITCH]: undefined,
          INVOLVE_RECONCILIATION_ENABLED: undefined,
          ADMIN_PARTNER_REFRESH_APPLY_ENABLED: undefined,
          MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
        },
        // The activity rows are read through the second connection
        // (`newRowsVia`), so the harness's own read is not a command.
        newRowsIn: [],
        effects: {
          admin_activity_events: newRowsVia(sideConnection, activity),
          commands,
          rows: rowChanges(sideConnection, touched),
          logs: everyLogEffect(),
          adminService: outside.calls.adminService,
          ingest: outside.calls.ingest,
        },
      },
    );
    app.connection = connection;

    const db: Db = {
      update: (model, filter, update) =>
        side.collection(collectionOf(model)).updateMany(filter, update),
      insert: (model, rows) =>
        side.collection(collectionOf(model)).insertMany(rows),
      remove: (model, filter) =>
        side.collection(collectionOf(model)).deleteMany(filter),
    };
    heldDb = () => db;

    /** A request made before the recorded one, which must succeed. */
    const setUp = async (name: string, setup: Setup) => {
      const res = await asCaller(caller, setup.as ?? {}, () =>
        request(server()).post(`${BASE}${setup.path}`).send(setup.body(name)),
      );
      if (res.status >= 300) {
        throw new Error(
          `Set-up ${setup.path} answered ${res.status}: ${res.text}`,
        );
      }
    };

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
      // Every unique index exists before a seed, so a row the real
      // collection could not hold is refused here.
      for (const seed of Object.values(SEEDS)) {
        await connection().model(seed.model).createIndexes();
      }
      await side.createCollection(STAND_IN_WRITES);
      await buildIndexFence(captured.get());
      await warmPool(connection());
    });

    afterAll(async () => {
      await side?.close();
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+[a-z]?/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      setStepClock(name, STEP_CLOCK);
      const now = new Date();
      const extra = opts.extra?.(now) ?? {};
      for (const [key, seed] of Object.entries(SEEDS) as Array<
        [SeedName, (typeof SEEDS)[SeedName]]
      >) {
        await replaceRows(side, collectionOf(seed.model), [
          ...(opts.only?.[key] ?? seed.rows),
          ...(extra[key] ?? []),
        ]);
      }
      await replaceRows(side, collectionOf(RUNS), opts.runs?.(now) ?? []);
      await replaceRows(side, collectionOf(PREVIEWS), []);
      await replaceRows(side, activity(), []);
      await replaceRows(side, STAND_IN_WRITES, []);
      outside.reset(opts.script);
      pinObjectIds();
      const spies: jest.SpyInstance[] = [pinPreviewTokens(name)];
      const service = captured.get();
      try {
        await withEnv(opts.env ?? {}, async () => {
          for (const setup of opts.previews ?? []) await setUp(name, setup);
          for (const setup of opts.applies ?? []) await setUp(name, setup);
          await opts.between?.(db);
          if (opts.later !== undefined) {
            jest.setSystemTime(new Date(Date.now() + opts.later));
          }
          if (opts.fence) forgetIndexFence(service);
          if (opts.fence === 'fail') {
            spies.push(
              rejectCalls(connection().model(RUNS), 'createIndexes', [1]),
            );
          }
          for (const fail of opts.fail ?? []) {
            if ('collectionFind' in fail) {
              spies.push(
                rejectAtToArray(
                  connection().model(fail.model).collection,
                  'find',
                  fail.collectionFind,
                  () => commands.quiet(4),
                ),
              );
              continue;
            }
            const model = connection().model(fail.model);
            spies.push(
              fail.how === 'reject'
                ? rejectCalls(model, fail.method, fail.calls)
                : rejectAtExec(model, fail.method, fail.calls, () =>
                    commands.quiet(4),
                  ),
            );
          }
          if (opts.beforeCreate) {
            const { rival } = opts.beforeCreate;
            const model = connection().model(opts.beforeCreate.model);
            const original = model.create.bind(model);
            let fired = false;
            spies.push(
              jest.spyOn(model, 'create').mockImplementation((async (
                ...args: unknown[]
              ) => {
                if (!fired) {
                  fired = true;
                  await rival(db);
                }
                return (original as (...rest: unknown[]) => unknown)(...args);
              }) as never),
            );
          }
          if (opts.seam) {
            const { rival } = opts.seam;
            spies.push(
              beforeExec(
                connection().model(opts.seam.model),
                opts.seam.method,
                opts.seam.nth,
                () => rival(db),
              ),
            );
          }
          await asCaller(caller, opts.as ?? {}, () =>
            replay(name, typeof req === 'function' ? req(name) : req),
          );
        });
      } finally {
        for (const spy of spies.reverse()) spy.mockRestore();
        if (opts.fence) await buildIndexFence(service);
      }
    });
  },
);
