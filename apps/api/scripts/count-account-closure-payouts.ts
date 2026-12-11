/**
 * READ-ONLY count before ACCOUNT_CLOSURE_PAYOUT_ENABLED is switched on (#3113
 * founder decision 17, slice 4). There is no apply mode.
 *
 * For every member whose deletion is pending (`deletion_requested_at` is a
 * date and the account is not erased), it runs the plan the deletion's filing
 * runs, `AccountClosurePayoutService.plan(userId)`, with the filing's own
 * balance read (no display FX), and prints counts only:
 *   - would be paid: how many, and the THB total, added in whole satang;
 *   - held, by reason: how many, the THB total of the balances it read, and
 *     how many balances it did not read (the plan stops before the balance
 *     for a frozen wallet, a market with no bank rail and an erased account);
 *   - errors, by error class and HTTP status, never by message;
 *   - new deletion requests in the last 30 days, so the flow rate shows.
 * `plan()` never reads the switch, so "would be paid" is what the filing
 * would file with the switch on. The switch is only reported.
 *
 * It never writes:
 *   - it boots only what `plan()` needs (closureCountModule): no index build,
 *     no collection creation, no countries seed and no FX store; every other
 *     dependency is a stand-in that throws on any property read it does not
 *     answer for;
 *   - refuseDatabaseWrites() makes every write method of the driver's
 *     Collection, Db, Admin and MongoClient prototypes throw (and
 *     Admin.validateCollection), refuses a $out or $merge stage in an
 *     aggregate's pipeline, in its `out` option or through a cursor's
 *     addStage, hands the driver a copy of the checked pipeline, and refuses
 *     every raw command outside a read allowlist, all before it connects;
 *   - its own reads are two countDocuments (each an aggregate) and an _id-only
 *     find, each with maxTimeMS, through readOnlyAuditDb.
 *
 * PDPA: no member id, email, phone number, name or bank detail is printed.
 *
 * Production (the gogocash-api container has no npm):
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/count-account-closure-payouts.ts
 * Exit codes: 0 counted, 1 runtime error, 2 usage or refused (over the cap).
 */

import 'dotenv/config';

import { DynamicModule, HttpException, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import mongoose, { type Connection, type Model } from 'mongoose';
import { cutMoneyToMinor } from '@gogocash/contracts';

import { AdminActivityService } from '../src/admin/activity/admin-activity.service';
import {
  Membership,
  MembershipSchema,
} from '../src/admin/membership/schemas/membership.schema';
import {
  AdminRegion,
  AdminRegionSchema,
} from '../src/admin/scope/admin-region.schema';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from '../src/admin/rewards/schemas/reward-key.schema';
import { MongoCountriesAdapter } from '../src/countries/countries.mongo.adapter';
import { CountriesService } from '../src/countries/countries.service';
import {
  CountryEntry,
  CountryEntrySchema,
  type CountryDocument,
} from '../src/countries/schemas/country.schema';
import { GoGoPassIndexReadinessService } from '../src/customer-billing/gogopass-index-readiness.service';
import { REVENUECAT_OPTIONS } from '../src/customer-billing/revenuecat.types';
import { InvolveService } from '../src/involve/involve.service';
import {
  LegalDocument,
  LegalDocumentSchema,
  type LegalDocumentDocument,
} from '../src/legal-documents/schemas/legal-document.schema';
import { MongoMarketAvailabilityAdapter } from '../src/market-availability/market-availability.mongo.adapter';
import { MarketAvailabilityService } from '../src/market-availability/market-availability.service';
import {
  MarketAvailabilityEntry,
  MarketAvailabilityEntrySchema,
  type MarketAvailabilityEntryDocument,
} from '../src/market-availability/schemas/market-availability.schema';
import { NotificationService } from '../src/notification/notification.service';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { OpsAlertService } from '../src/ops-alert/ops-alert.service';
import { PointService } from '../src/point/point.service';
import { Quest, QuestSchema } from '../src/point/schemas/quest.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from '../src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import { UserService } from '../src/user/user.service';
import {
  type AccountClosurePayoutPlan,
  closurePayoutSkipReasonOf,
  isAccountClosurePayoutEnabled,
} from '../src/withdraw/account-closure-payout';
import { MongoAccountClosurePayoutAdapter } from '../src/withdraw/account-closure-payout.mongo.adapter';
import { AccountClosurePayoutService } from '../src/withdraw/account-closure-payout.service';
import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import {
  FeeRate,
  FeeRateSchema,
  type FeeRateDocument,
} from '../src/withdraw/schemas/feeRate.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from '../src/withdraw/schemas/gogopass-benefit-redemption.schema';
import {
  RewardList,
  RewardListSchema,
} from '../src/withdraw/schemas/rewardList.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from '../src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from '../src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  Withdraw,
  WithdrawSchema,
} from '../src/withdraw/schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from '../src/withdraw/schemas/withdrawMethod.schema';
import { WithdrawService } from '../src/withdraw/withdraw.service';
import { WITHDRAW_READ_PORT_PROVIDER } from '../src/withdraw/withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from '../src/withdraw/withdraw-store.mongo.adapter';
import { resolveScriptDataStore } from './pg-script-client';
import {
  describeMongoTarget,
  formatMinor,
  parseReadOnlyAuditArgs,
  readOnlyAuditDb,
  type ReadOnlyCollection,
  redactSecrets,
} from './read-only-audit-cli';

/** More pending deletions than this and the count refuses, before any plan. */
export const CLOSURE_COUNT_MAX_MEMBERS = 500;
/** Pending members read per page (an _id-only keyset page). */
export const CLOSURE_COUNT_BATCH_SIZE = 100;
/** maxTimeMS on each of the count's own reads. */
export const CLOSURE_COUNT_MAX_TIME_MS = 30_000;
const NEW_REQUEST_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A pending deletion exactly as the filing sees one: `deletion_requested_at`
 * is a date (`fileForDeletion` checks `instanceof Date`) and the account is
 * not erased. A cancel clears the stamp; the purge keeps it and sets
 * `anonymized_at`. A fresh object per call: a driver or Mongoose may mutate a
 * filter it is given.
 */
export function pendingDeletionFilter(): Record<string, unknown> {
  return {
    deletion_requested_at: { $type: 'date' },
    anonymized_at: null,
  };
}

/** Deletion requests stamped in the 30 days before `now` (member or admin). */
export function newDeletionRequestsFilter(now: Date): Record<string, unknown> {
  return {
    deletion_requested_at: {
      $gte: new Date(now.getTime() - NEW_REQUEST_WINDOW_MS),
    },
  };
}

/** Every reason the plan (or the filing's refusal mapping) holds a balance for. */
export const CLOSURE_COUNT_HELD_REASONS = [
  'no_balance',
  'below_minimum',
  'already_filed',
  'no_bank_method',
  'payout_details_invalid',
  'withdrawals_paused',
  'wallet_frozen',
  'no_bank_rail',
  'anonymized',
  'balance_unavailable',
] as const;

type ClosureCountBucket = {
  count: number;
  satang: number;
  balanceNotRead: number;
};

export type ClosureCountSummary = {
  /** Members whose plan ran: every pending deletion read. */
  pendingDeletions: number;
  wouldBePaid: { count: number; satang: number };
  held: Map<string, ClosureCountBucket>;
  errors: Map<string, number>;
  newRequestsLast30Days: number;
};

export type ClosureCountResult =
  | { kind: 'counted'; summary: ClosureCountSummary }
  | {
      kind: 'refused';
      reason: 'pending_over_cap';
      pendingDeletions: number;
      cap: number;
    };

/** The one call the count makes on AccountClosurePayoutService. */
export type ClosureCountPlanner = {
  plan(userId: string): Promise<AccountClosurePayoutPlan>;
};

function emptySummary(): ClosureCountSummary {
  return {
    pendingDeletions: 0,
    wouldBePaid: { count: 0, satang: 0 },
    held: new Map(
      CLOSURE_COUNT_HELD_REASONS.map((reason) => [
        reason,
        { count: 0, satang: 0, balanceNotRead: 0 },
      ]),
    ),
    errors: new Map(),
    newRequestsLast30Days: 0,
  };
}

function heldBucket(
  summary: ClosureCountSummary,
  reason: string,
): ClosureCountBucket {
  let bucket = summary.held.get(reason);
  if (!bucket) {
    bucket = { count: 0, satang: 0, balanceNotRead: 0 };
    summary.held.set(reason, bucket);
  }
  return bucket;
}

/**
 * An error as the count may print it: the class name, plus the HTTP status
 * for an HttpException. Never the message, which can quote an id.
 */
export function closureCountErrorKey(error: unknown): string {
  if (error instanceof HttpException) {
    return `${error.name}:${error.getStatus()}`;
  }
  if (error instanceof Error) return error.name;
  return 'UnknownError';
}

function tallyPlan(
  summary: ClosureCountSummary,
  plan: AccountClosurePayoutPlan,
): void {
  if (plan.kind === 'payable') {
    summary.wouldBePaid.count += 1;
    summary.wouldBePaid.satang += cutMoneyToMinor(plan.amount);
    return;
  }
  const bucket = heldBucket(summary, plan.reason);
  bucket.count += 1;
  if (plan.minWithdraw === null) {
    // The plan stopped before it read the balance (its amount is 0).
    bucket.balanceNotRead += 1;
  } else {
    bucket.satang += cutMoneyToMinor(plan.amount);
  }
}

function tallyError(summary: ClosureCountSummary, error: unknown): void {
  // The filing holds the balance for the same refusals (fileForDeletion).
  const reason = closurePayoutSkipReasonOf(error);
  if (reason) {
    const bucket = heldBucket(summary, reason);
    bucket.count += 1;
    bucket.balanceNotRead += 1;
    return;
  }
  const key = closureCountErrorKey(error);
  summary.errors.set(key, (summary.errors.get(key) ?? 0) + 1);
}

/**
 * The count. `users` is the read-only `users` collection and `planner` is
 * AccountClosurePayoutService. Each plan gets the member id alone, so the
 * balance is read as the filing reads it. One member at a time.
 */
export async function runAccountClosurePayoutCount(input: {
  users: ReadOnlyCollection;
  planner: ClosureCountPlanner;
  now: Date;
  cap?: number;
  batchSize?: number;
}): Promise<ClosureCountResult> {
  const cap = input.cap ?? CLOSURE_COUNT_MAX_MEMBERS;
  const batchSize = input.batchSize ?? CLOSURE_COUNT_BATCH_SIZE;
  const pending = await input.users.countDocuments(pendingDeletionFilter());
  if (pending > cap) {
    return {
      kind: 'refused',
      reason: 'pending_over_cap',
      pendingDeletions: pending,
      cap,
    };
  }
  const summary = emptySummary();
  summary.newRequestsLast30Days = await input.users.countDocuments(
    newDeletionRequestsFilter(input.now),
  );
  let lastId: unknown = null;
  let pageLength = 0;
  do {
    const filter =
      lastId === null
        ? pendingDeletionFilter()
        : { ...pendingDeletionFilter(), _id: { $gt: lastId } };
    const page = await input.users
      .find(filter, { _id: 1 }, { sort: { _id: 1 }, limit: batchSize })
      .toArray();
    pageLength = page.length;
    const seen = summary.pendingDeletions + pageLength;
    if (seen > cap) {
      return {
        kind: 'refused',
        reason: 'pending_over_cap',
        pendingDeletions: seen,
        cap,
      };
    }
    for (const row of page) {
      summary.pendingDeletions += 1;
      try {
        tallyPlan(summary, await input.planner.plan(String(row._id)));
      } catch (error) {
        tallyError(summary, error);
      }
    }
    if (pageLength > 0) lastId = page[pageLength - 1]._id;
  } while (pageLength === batchSize);
  return { kind: 'counted', summary };
}

/** The printed answer: counts and 2 dp THB strings made from whole satang. */
export function formatAccountClosurePayoutCount(
  result: ClosureCountResult,
  meta: { now: Date; switchOn: boolean },
): Record<string, unknown> {
  const head = {
    script: 'count-account-closure-payouts',
    issue: 3113,
    read_only: true,
    read_at: meta.now.toISOString(),
    switch_on_now: meta.switchOn,
  };
  if (result.kind === 'refused') {
    return {
      ...head,
      refused: result.reason,
      pending_deletions: result.pendingDeletions,
      cap: result.cap,
    };
  }
  const { summary } = result;
  return {
    ...head,
    pending_deletions: summary.pendingDeletions,
    would_be_paid: {
      count: summary.wouldBePaid.count,
      thb_total: formatMinor(summary.wouldBePaid.satang),
    },
    held: Object.fromEntries(
      [...summary.held].map(([reason, bucket]) => [
        reason,
        {
          count: bucket.count,
          thb_total_read: formatMinor(bucket.satang),
          balance_not_read: bucket.balanceNotRead,
        },
      ]),
    ),
    errors: Object.fromEntries(summary.errors),
    new_requests_last_30_days: summary.newRequestsLast30Days,
  };
}

export class ClosureCountRefusedError extends Error {
  override name = 'ClosureCountRefusedError';
}

/**
 * Names Nest reads on every provider; a stand-in answers undefined. Nest reads
 * `constructor` while it scans providers (discoverable-meta-host-collection.js):
 * undefined makes it fall back to the metatype, which is null for a value
 * provider, so discovery finds no metadata key and moves on.
 */
const NEST_PROBED_NAMES = new Set([
  'constructor',
  'then',
  'onModuleInit',
  'onApplicationBootstrap',
  'onModuleDestroy',
  'beforeApplicationShutdown',
  'onApplicationShutdown',
]);

/**
 * A dependency `plan()` never uses (audit log, notices, ops alerts, partner
 * calls, points). Any property read throws ClosureCountRefusedError, so a read
 * never answers with a default (a call throws at the read). Nest finds no
 * lifecycle hook on it, and symbols read as undefined, so nothing runs at boot.
 */
export function refusingStandIn(label: string): object {
  return new Proxy(Object.freeze({}), {
    get(_target, property) {
      if (typeof property !== 'string') return undefined;
      if (NEST_PROBED_NAMES.has(property)) return undefined;
      throw new ClosureCountRefusedError(
        `${label}.${property} is not available in the read-only closure payout count.`,
      );
    },
  });
}

/**
 * AccountClosurePayoutService hands its filing function, its cancel (#5862
 * R-L6) and its daily sweep (#5862 L-6) to UserService at boot
 * (onModuleInit). Here nothing keeps them, so nothing can file or reject.
 */
const CLOSURE_COUNT_USER_SERVICE = Object.freeze({
  setAccountClosurePayout: (): void => undefined,
  setAccountClosurePayoutCancel: (): void => undefined,
  setAccountClosurePayoutSweep: (): void => undefined,
});

@Module({})
class AccountClosureCountModule {}

/**
 * Only what `AccountClosurePayoutService.plan()` needs: the real plan, the
 * withdraw balance, market availability and the countries registry, over a
 * connection that builds no index and creates no collection. No FxModule, so
 * the FX helper keeps no stored table and sends no alert: rates are fetched
 * live and kept in memory.
 */
export function closureCountModule(uri: string): DynamicModule {
  return {
    module: AccountClosureCountModule,
    imports: [
      MongooseModule.forRoot(uri, {
        autoIndex: false,
        autoCreate: false,
        readPreference: 'secondaryPreferred',
        appName: 'count-account-closure-payouts',
        serverSelectionTimeoutMS: 15_000,
        socketTimeoutMS: 120_000,
        retryAttempts: 1,
      }),
      MongooseModule.forFeature([
        { name: User.name, schema: UserSchema },
        { name: Withdraw.name, schema: WithdrawSchema },
        { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
        { name: FeeRate.name, schema: FeeRateSchema },
        { name: Offer.name, schema: OfferSchema },
        { name: Conversion.name, schema: ConversionSchema },
        { name: RewardList.name, schema: RewardListSchema },
        { name: Quest.name, schema: QuestSchema },
        { name: UserMyCashback.name, schema: UserMyCashbackSchema },
        { name: WithdrawFeeCoupon.name, schema: WithdrawFeeCouponSchema },
        {
          name: WithdrawFeeCouponRedemption.name,
          schema: WithdrawFeeCouponRedemptionSchema,
        },
        {
          name: GoGoPassBenefitRedemption.name,
          schema: GoGoPassBenefitRedemptionSchema,
        },
        { name: Membership.name, schema: MembershipSchema },
        { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
        // #5484: WithdrawService injects the reward key store; the count
        // never grants a reward, so neither is read or written here.
        { name: RewardKeyRefusal.name, schema: RewardKeyRefusalSchema },
        { name: RewardKeyRelease.name, schema: RewardKeyReleaseSchema },
        {
          name: MarketAvailabilityEntry.name,
          schema: MarketAvailabilityEntrySchema,
        },
        { name: LegalDocument.name, schema: LegalDocumentSchema },
        { name: CountryEntry.name, schema: CountryEntrySchema },
        { name: AdminRegion.name, schema: AdminRegionSchema },
      ]),
    ],
    providers: [
      {
        provide: AccountClosurePayoutService,
        useFactory: (
          userModel: Model<User>,
          withdrawModel: Model<Withdraw>,
          withdrawMethodModel: Model<WithdrawMethod>,
          withdrawService: WithdrawService,
          marketAvailability: MarketAvailabilityService,
          userService: UserService,
          countries: CountriesService,
        ): AccountClosurePayoutService =>
          new AccountClosurePayoutService(
            // #6405 Part 20a: the plan's member, closure-key and method reads
            // moved into the adapter; Part 20b: the daily sweep's read too.
            new MongoAccountClosurePayoutAdapter(
              userModel,
              withdrawModel,
              withdrawMethodModel,
            ),
            withdrawService,
            marketAvailability,
            userService,
            countries,
          ),
        inject: [
          getModelToken(User.name),
          getModelToken(Withdraw.name),
          getModelToken(WithdrawMethod.name),
          WithdrawService,
          MarketAvailabilityService,
          UserService,
          CountriesService,
        ],
      },
      WithdrawService,
      WITHDRAW_STORE_PORT_PROVIDER,
      WITHDRAW_READ_PORT_PROVIDER,
      {
        provide: MarketAvailabilityService,
        useFactory: (
          entryModel: Model<MarketAvailabilityEntryDocument>,
          feeRateModel: Model<FeeRateDocument>,
          legalModel: Model<LegalDocumentDocument>,
          activity: AdminActivityService,
          countries: CountriesService,
        ): MarketAvailabilityService =>
          new MarketAvailabilityService(
            // #6396 Part 9: the fee and legal reads moved into the adapter.
            new MongoMarketAvailabilityAdapter(
              entryModel,
              feeRateModel,
              legalModel,
            ),
            activity,
            countries,
          ),
        inject: [
          getModelToken(MarketAvailabilityEntry.name),
          getModelToken(FeeRate.name),
          getModelToken(LegalDocument.name),
          AdminActivityService,
          CountriesService,
        ],
      },
      {
        provide: CountriesService,
        useFactory: (
          entryModel: Model<CountryDocument>,
          regionModel: Model<AdminRegion>,
          activity: AdminActivityService,
        ): CountriesService => {
          const countries = new CountriesService(
            new MongoCountriesAdapter(entryModel, regionModel),
            activity,
          );
          // Its boot hook upserts every ISO-3166 row. The count only lists.
          countries.onApplicationBootstrap = (): void => undefined;
          return countries;
        },
        inject: [
          getModelToken(CountryEntry.name),
          getModelToken(AdminRegion.name),
          AdminActivityService,
        ],
      },
      { provide: UserService, useValue: CLOSURE_COUNT_USER_SERVICE },
      {
        provide: AdminActivityService,
        useValue: refusingStandIn('AdminActivityService'),
      },
      { provide: InvolveService, useValue: refusingStandIn('InvolveService') },
      { provide: PointService, useValue: refusingStandIn('PointService') },
      {
        provide: NotificationService,
        useValue: refusingStandIn('NotificationService'),
      },
      {
        provide: OpsAlertService,
        useValue: refusingStandIn('OpsAlertService'),
      },
      {
        provide: GoGoPassIndexReadinessService,
        useValue: refusingStandIn('GoGoPassIndexReadinessService'),
      },
      {
        provide: REVENUECAT_OPTIONS,
        useValue: refusingStandIn('REVENUECAT_OPTIONS'),
      },
    ],
  };
}

const COLLECTION_WRITE_METHODS = [
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'bulkWrite',
  'initializeOrderedBulkOp',
  'initializeUnorderedBulkOp',
  'createIndex',
  'createIndexes',
  'dropIndex',
  'dropIndexes',
  'createSearchIndex',
  'createSearchIndexes',
  'updateSearchIndex',
  'dropSearchIndex',
  'drop',
  'rename',
] as const;

const DB_WRITE_METHODS = [
  'createCollection',
  'dropCollection',
  'dropDatabase',
  'renameCollection',
  'createIndex',
  'removeUser',
  'setProfilingLevel',
  // Runs any command, reads included, so it is refused outright.
  'runCursorCommand',
] as const;

// validateCollection runs its own operation, not Admin.command, and copies
// every option it is given into the validate command.
const ADMIN_WRITE_METHODS = ['removeUser', 'validateCollection'] as const;

const CLIENT_WRITE_METHODS = ['bulkWrite'] as const;

/** The raw commands a count may run. A raw command's first key names it. */
const READ_COMMANDS: ReadonlySet<string> = new Set([
  'ping',
  'hello',
  'isMaster',
  'buildInfo',
  // The driver's own spelling, used by Admin.buildInfo and serverInfo.
  'buildinfo',
  'listCollections',
  'listIndexes',
  'count',
  'find',
  'aggregate',
  'distinct',
  'collStats',
  'dbStats',
]);

/** A prototype method, as the driver's are called here. */
type Method = (...args: unknown[]) => unknown;

/** A pipeline stage that writes: `$out` or `$merge` as a key of the stage. */
function writesStage(stage: unknown): boolean {
  return (
    typeof stage === 'object' &&
    stage !== null &&
    ('$out' in stage || '$merge' in stage)
  );
}

/** Why an aggregate pipeline may not run, or null if it may. */
function pipelineRefusal(pipeline: unknown): string | null {
  if (pipeline === undefined) return null;
  if (!Array.isArray(pipeline)) {
    return 'aggregate refused: the pipeline is not an array, so it cannot be checked for $out or $merge';
  }
  return pipeline.some(writesStage)
    ? 'aggregate refused: a $out or $merge stage writes'
    : null;
}

/** Why a raw command may not run, or null if it may. */
function commandRefusal(command: unknown): string | null {
  const name =
    typeof command === 'object' && command !== null && !Array.isArray(command)
      ? Object.keys(command)[0]
      : undefined;
  if (name === undefined) {
    return 'command refused: a raw command must be a document that names its command';
  }
  if (!READ_COMMANDS.has(name)) {
    return `command ${name} refused: only read commands run through this count`;
  }
  if (name === 'aggregate') {
    return pipelineRefusal((command as { pipeline?: unknown }).pipeline);
  }
  return null;
}

/**
 * Why an aggregate call may not run, or null if it may. The driver turns a
 * string `out` option into a $out stage when the cursor first reads
 * (operations/aggregate.js), outside the pipeline, so the option is checked
 * too.
 */
function aggregateRefusal([pipeline, options]: unknown[]): string | null {
  const out = (options as { out?: unknown } | undefined)?.out;
  if (out !== undefined && out !== null) {
    return 'aggregate refused: the out option adds a $out stage, which writes';
  }
  return pipelineRefusal(pipeline);
}

/**
 * The driver's cursor keeps the pipeline array it is handed and builds the
 * command from it only at the first read (cursor/aggregation_cursor.js), so
 * the driver gets a copy of the checked array: a stage pushed onto the
 * caller's array later never reaches the cursor.
 */
function withPipelineCopy(args: unknown[]): unknown[] {
  const [pipeline, ...rest] = args;
  return Array.isArray(pipeline) ? [[...pipeline], ...rest] : args;
}

/** Why a cursor's addStage (out() included) may not run, or null. */
function stageRefusal([stage]: unknown[]): string | null {
  return writesStage(stage)
    ? 'addStage refused: a $out or $merge stage writes'
    : null;
}

export class ClosureCountWriteRefusedError extends Error {
  override name = 'ClosureCountWriteRefusedError';
}

/**
 * Defence in depth, installed before it connects. Mongoose and this script
 * reach MongoDB only through `mongoose.mongo`, the driver mongoose bundles, so
 * its prototypes carry every path:
 *   - every write method of Collection, Db, Admin and MongoClient throws, and
 *     so does Admin.validateCollection;
 *   - an aggregate (Collection or Db) with a $out or $merge stage, or with the
 *     `out` option, throws; any other reaches the driver with a copy of the
 *     checked pipeline, so a stage pushed onto the caller's array later never
 *     runs (countDocuments is one such read);
 *   - a cursor's addStage, and so out(), throws for a $out or $merge stage;
 *   - Db.command and Admin.command run a read command only (READ_COMMANDS), and
 *     an aggregate command only without $out or $merge.
 * Returns the undo, for tests.
 */
export function refuseDatabaseWrites(): () => void {
  const saved: Array<[object, string, PropertyDescriptor | undefined]> = [];
  const put = (target: object, name: string, value: unknown): void => {
    saved.push([target, name, Object.getOwnPropertyDescriptor(target, name)]);
    Object.defineProperty(target, name, {
      configurable: true,
      writable: true,
      value,
    });
  };
  const refuse = (target: object, names: readonly string[]): void => {
    for (const name of names) {
      put(target, name, () => {
        throw new ClosureCountWriteRefusedError(
          `${name} refused: the closure payout count never writes.`,
        );
      });
    }
  };
  const guard = (
    target: object,
    name: string,
    refusalOf: (args: unknown[]) => string | null,
    passOn: (args: unknown[]) => unknown[] = (args) => args,
  ): void => {
    const original = (target as Record<string, Method>)[name];
    put(target, name, function (this: unknown, ...args: unknown[]): unknown {
      const reason = refusalOf(args);
      if (reason !== null) throw new ClosureCountWriteRefusedError(reason);
      return original.apply(this, passOn(args));
    });
  };
  const { AggregationCursor, Collection, Db, Admin, MongoClient } =
    mongoose.mongo;
  refuse(Collection.prototype, COLLECTION_WRITE_METHODS);
  refuse(Db.prototype, DB_WRITE_METHODS);
  refuse(Admin.prototype, ADMIN_WRITE_METHODS);
  refuse(MongoClient.prototype, CLIENT_WRITE_METHODS);
  guard(Collection.prototype, 'aggregate', aggregateRefusal, withPipelineCopy);
  guard(Db.prototype, 'aggregate', aggregateRefusal, withPipelineCopy);
  guard(Db.prototype, 'command', ([command]) => commandRefusal(command));
  guard(Admin.prototype, 'command', ([command]) => commandRefusal(command));
  guard(AggregationCursor.prototype, 'addStage', stageRefusal);
  return () => {
    for (const [target, name, descriptor] of saved.reverse()) {
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else delete (target as Record<string, unknown>)[name];
    }
  };
}

/** Boots closureCountModule on `uri`, runs the count and closes. Never writes. */
export async function countAccountClosurePayouts(
  uri: string,
  now: Date,
): Promise<ClosureCountResult> {
  const app = await NestFactory.createApplicationContext(
    closureCountModule(uri),
    { logger: false, abortOnError: false },
  );
  try {
    const connection = app.get<Connection>(getConnectionToken());
    return await runAccountClosurePayoutCount({
      users: readOnlyAuditDb(
        connection.db!,
        CLOSURE_COUNT_MAX_TIME_MS,
      ).collection('users'),
      planner: app.get(AccountClosurePayoutService),
      now,
    });
  } finally {
    await app.close();
  }
}

const USAGE = `Usage, in the gogocash-api container:
  cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/count-account-closure-payouts.ts [--dry-run] [--json]

Read-only (#3113 decision 17, slice 4). For every member whose deletion is
pending, runs the closure payout plan the deletion's filing runs and prints
counts only: would be paid (count, THB total), held by reason (count, THB
total read, balances not read), errors by class and HTTP status, and new deletion
requests in the last 30 days. No ids, emails, names or bank details.
There is no apply mode: --dry-run and --json change nothing (the answer is
always JSON), and any write-looking flag is refused. It refuses above
${CLOSURE_COUNT_MAX_MEMBERS} pending deletions.

Requires MONGO_URI. Exit codes: 0 counted, 1 runtime error, 2 usage or refused.`;

/** The command line. Returns the exit code; every refusal comes before any connection. */
export async function runClosureCountCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let help = false;
  try {
    help = parseReadOnlyAuditArgs(argv).help;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (help) {
    console.log(USAGE);
    return 0;
  }
  try {
    if (resolveScriptDataStore(env) === 'postgres') {
      console.error(
        'count-account-closure-payouts: DATA_STORE=postgres is not supported yet — AccountClosurePayoutService/WithdrawService still run on Mongo-only ports (pending Wave 4F-2 AccountClosurePayoutPort / WithdrawReadPort). Failing closed before connecting.',
      );
      return 2;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const uri = env.MONGO_URI;
  if (!uri) {
    console.error(
      'MONGO_URI is required (run it in the gogocash-api container).',
    );
    return 2;
  }
  const target = describeMongoTarget(uri);
  if (!target) {
    console.error(
      'MONGO_URI is not a mongodb:// or mongodb+srv:// URI this count can describe safely. Refusing to connect.',
    );
    return 2;
  }
  console.error(
    `count-account-closure-payouts: target ${target.hosts.join(',')}/${
      target.database ?? '(driver default)'
    } (read-only)`,
  );
  refuseDatabaseWrites();
  try {
    const now = new Date();
    const result = await countAccountClosurePayouts(uri, now);
    console.log(
      JSON.stringify(
        formatAccountClosurePayoutCount(result, {
          now,
          switchOn: isAccountClosurePayoutEnabled(env),
        }),
        null,
        2,
      ),
    );
    return result.kind === 'refused' ? 2 : 0;
  } catch (error) {
    const e = error as { name?: string; codeName?: string };
    const detail =
      typeof e?.codeName === 'string'
        ? `${e.name ?? 'Error'} ${e.codeName}`
        : (e?.name ?? 'Error');
    console.error(
      `count-account-closure-payouts failed: ${redactSecrets(detail, uri)}`,
    );
    return 1;
  }
}

if (require.main === module) {
  void runClosureCountCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
