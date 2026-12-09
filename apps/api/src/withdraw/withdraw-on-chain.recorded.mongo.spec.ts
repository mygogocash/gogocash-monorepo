import { createHash, randomUUID } from 'node:crypto';

import { HttpException, Module } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { ethers } from 'ethers';
import mongoose, { type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  pinObjectIds,
  rowChanges,
} from 'src/admin/brand-grouping/testing/recorded-effects';
import {
  asCaller,
  failCalls,
  rejectCalls,
  setStepClock,
} from 'src/admin/brand-grouping/testing/recording-kit';
import {
  rejectAtExec,
  withEnv,
} from 'src/admin/gogopass/testing/recorded-reads';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  STEP_CLOCK,
  fixedId,
  newRowsVia,
  replaceRows,
  warmPool,
  wireCommands,
  type Row,
} from 'src/admin/money-operations/testing/recording-effects';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ReauthProofService } from 'src/auth/reauth-proof.service';
import { CountriesModule } from 'src/countries/countries.module';
import { CountriesService } from 'src/countries/countries.service';
import { GOGOPASS_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-index.contract';
import { GoGoPassIndexReadinessService } from 'src/customer-billing/gogopass-index-readiness.service';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { InvolveService } from 'src/involve/involve.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { MarketAvailabilityEntry } from 'src/market-availability/schemas/market-availability.schema';
import { NotificationService } from 'src/notification/notification.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { PointService } from 'src/point/point.service';
import { Quest } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';

import { AdminMemberErasureService } from './admin-member-erasure.service';
import { Conversion } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import {
  GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from './schemas/gogopass-benefit-redemption.schema';
import { RewardList } from './schemas/rewardList.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import { WithdrawFeeCoupon } from './schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from './schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import { UserContactOtpService } from './user-contact-otp.service';
import {
  ChainRecordOutcomeUnknownError,
  ChainRecordRejectedError,
} from './withdraw-chain';
import { WithdrawController } from './withdraw.controller';
import { WITHDRAW_READ_PORT_PROVIDER } from './withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';
import { WithdrawService } from './withdraw.service';

/**
 * #6405 Part 23b: what the on-chain withdrawal lane of `WithdrawController`
 * answers, which driver commands it sends, which rows it changes, which audit
 * rows it writes and what it tells the services outside the move, recorded on
 * today's code before `WithdrawService` moves behind the data-access layer
 * (Parts 26 and 27).
 *
 * Routes:
 * - `POST /withdraw/signature` -> `getSign` (the member's signed payout
 *   authorization, with `reconcileExpiredSignatureReservations` before it);
 * - `POST /withdraw` -> `create` (the reservation, the chain record and the
 *   promotion of a signed authorization).
 *
 * Part 23a recorded the MiniPay manual request, mark-paid and approve. The
 * bank transfer, the payout-detail correction and the reward routes are the
 * rest of Part 23 (see the next-steps note of this Part).
 *
 * `WithdrawOnChainRecordedModule` wires the real controller and the real
 * `WithdrawService` with the models these routes read or write (`User`,
 * `Withdraw`, `FeeRate`, `GoGoPassBenefitRedemption`, `AdminActivityEvent`,
 * and `Membership` for the boot), the real `AdminActivityService` and its
 * port, and the real `AdminScopeModule`, `CountriesModule`,
 * `MarketAvailabilityModule` and `RevenueCatConfigurationModule`. Every guard
 * of the controller is replaced; the caller is set per step.
 *
 * STAND-INS, each a public method of the service under record:
 * - `checkWithdraw` (the balance and the conversions it is made of) and
 *   `checkWithdrawMyCashback` (the MyCashback half): Part 22a's subject, and
 *   they read live rates. Each step answers its own (`gate`, `myCashback`);
 *   `balanceGate` keeps each call with the keys of its rate options.
 * - `getConversionIdsWithdrawedByUserId` (the contract's recorded ids),
 *   `createRecordOnChain` (the chain-record transaction, signed with the
 *   server's key) and `getChainRecordReceiptState` (its receipt): the chain's
 *   RPC. Each step answers them (`onChain`, `write`, `receipt`); `chain`
 *   keeps each call. A failed read answers the 503 the real read gives when
 *   it fails closed.
 * - `NotificationService.dispatch`, `OpsAlertService.dispatch` and
 *   `AnalyticsService.capture` keep their calls in `outside`. An analytics id
 *   hash is kept as `<hash>`, since its key is the environment's.
 * - Everything these routes never reach (the other models of the service,
 *   `InvolveService`, `PointService`, `UserContactOtpService`,
 *   `AdminMemberErasureService` and `ReauthProofService`): an empty object, so
 *   a call would fail the step loudly.
 *
 * The signature is made with a synthetic key (`0x` and `2` 64 times), so it
 * is the same on every run. The chain-record lease owner is a `randomUUID`,
 * pinned per step.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); every driver command on the five collections, whole, with every
 * commit and abort; every row change of the four seeded collections (read
 * through a second connection); the new `admin_activity_events` rows; every
 * log line; and the stand-ins' calls.
 *
 * MONEY. Amounts are binary floats on today's code; the signed amount is
 * atomic (six decimals on Celo). The D11 steps record the six-decimal edge: a
 * signature for a balance of 12.345678 is issued and one millionth off is
 * refused, and a request equal to that balance is reserved and one millionth
 * more is refused.
 */

const UUID_KEY = '__withdrawOnChainRecordedUuid';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { [UUID_KEY]?: number };
      slot[UUID_KEY] = (slot[UUID_KEY] ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot[UUID_KEY]).padStart(12, '0')}`;
    },
  };
});

/** Restarts the pinned UUIDs; fails if the service would not see the mock. */
function resetUuids(): void {
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
  if (!String(randomUUID()).startsWith('00000000-0000-4000-8000-')) {
    throw new Error('randomUUID is not pinned');
  }
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
}

/** 6405, group 0x4a and up, then a counter: the same id on every run. */
const memberId = (n: number) => fixedId(0x4a, n);
const hex = (n: number) => memberId(n).toHexString();
const withdrawalId = (n: number) => fixedId(0x4b, n);
const at = (iso: string) => new Date(iso);

/** A synthetic EVM address: `0x` and the byte `b` forty times. */
const wallet = (b: string) => `0x${b.repeat(20)}`;
/** A synthetic transaction hash: `0x` and the byte `b` 64 times. */
const txHash = (b: string) => `0x${b.repeat(32)}`;

/** The Celo payout chain this file configures (a synthetic chain id). */
const CELO_CHAIN_ID = 42220;
const CELO_CONTRACT = wallet('c0');
/** A synthetic signing key; the unit spec of the service uses it too. */
const SIGNING_KEY = `0x${'2'.repeat(64)}`;

/** The step's clock, in Unix seconds (STEP_CLOCK plus a minute a step). */
const stepSeconds = (step: number) =>
  Math.floor(STEP_CLOCK.getTime() / 1000) + step * 60;

/**
 * The row without its `undefined` keys: the driver would store each as
 * `null`, and a step named for an absent field must not read a null one.
 */
const absentKeysOut = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

// ── The stand-ins ────────────────────────────────────────────────────────

type Balance = {
  netAmountTHB?: unknown;
  netAmount?: unknown;
  /** The conversion ids the balance is made of. */
  ids?: string[];
};
type Gate = Balance | (() => never);
type MyCashback = {
  availableTHB: number;
  availableUSD: number;
  conversionIdMyCashback: string[];
};

const balanceGate = (() => {
  const calls = callLog();
  let script: Gate = {};
  let half: MyCashback = {
    availableTHB: 0,
    availableUSD: 0,
    conversionIdMyCashback: [],
  };
  const keysOf = (fx: unknown) =>
    fx && typeof fx === 'object' ? Object.keys(fx).sort() : null;
  return {
    calls: calls.source,
    install(service: WithdrawService, next: Gate = {}, mcb?: MyCashback) {
      script = next;
      half = mcb ?? {
        availableTHB: 0,
        availableUSD: 0,
        conversionIdMyCashback: [],
      };
      const balance = jest
        .spyOn(service, 'checkWithdraw')
        .mockImplementation((async (
          id: string,
          access?: unknown,
          fx?: unknown,
        ) => {
          calls.record('checkWithdraw', id ?? null, access ?? null, keysOf(fx));
          if (typeof script === 'function') script();
          const answer = script as Balance;
          return {
            netAmountTHB: 'netAmountTHB' in answer ? answer.netAmountTHB : 400,
            netAmount: 'netAmount' in answer ? answer.netAmount : 12.5,
            data: (answer.ids ?? ['1001', '1002']).map((conversion_id) => ({
              conversion_id,
            })),
          };
        }) as never);
      const myCashback = jest
        .spyOn(service, 'checkWithdrawMyCashback')
        .mockImplementation((async (
          id: string,
          existingUser?: unknown,
          access?: unknown,
          fx?: unknown,
        ) => {
          calls.record(
            'checkWithdrawMyCashback',
            id ?? null,
            existingUser ?? null,
            access ?? null,
            keysOf(fx),
          );
          return { ...half };
        }) as never);
      return {
        mockRestore() {
          myCashback.mockRestore();
          balance.mockRestore();
        },
      };
    },
  };
})();

/** The balance gate refuses while the rate table cannot be read. */
function gateRefusesRates(): never {
  throw new HttpException(
    { code: 'FX_RATES_UNAVAILABLE', message: 'Rates are unavailable.' },
    503,
  );
}

/** What the contract says it recorded for the member, or a failed read. */
type OnChain = string[] | 'down';
/** How the chain-record transaction goes. */
type Write = 'recorded' | 'rejected' | 'unknown' | 'unsent';
/** What the chain-record receipt says, or a failed read. */
type Receipt = 'pending' | 'recorded' | 'rejected' | 'down';

/** The hashes the chain-record stand-in answers with. */
const BROADCAST_HASH = txHash('5b');
const RECORD_HASH = txHash('5c');

const chainRpc = (() => {
  const calls = callLog();
  let script: { onChain: OnChain; write: Write; receipt: Receipt } = {
    onChain: [],
    write: 'recorded',
    receipt: 'pending',
  };
  return {
    calls: calls.source,
    install(
      service: WithdrawService,
      next: { onChain?: OnChain; write?: Write; receipt?: Receipt },
    ) {
      script = {
        onChain: next.onChain ?? [],
        write: next.write ?? 'recorded',
        receipt: next.receipt ?? 'pending',
      };
      const read = jest
        .spyOn(service, 'getConversionIdsWithdrawedByUserId')
        .mockImplementation((async (
          userId: string,
          chainId: number,
          failClosed?: boolean,
        ) => {
          calls.record(
            'getConversionIdsWithdrawedByUserId',
            userId,
            chainId,
            failClosed ?? null,
          );
          if (script.onChain === 'down') {
            // What the real read throws when it fails closed.
            throw new HttpException(
              {
                message:
                  'Withdrawal authorization is temporarily unavailable while chain state is being verified.',
              },
              503,
            );
          }
          return [...script.onChain];
        }) as never);
      const write = jest
        .spyOn(service, 'createRecordOnChain')
        .mockImplementation((async (
          userId: string,
          chainId: number,
          conversionIds: number[],
          onBroadcast?: (hash: string) => Promise<void>,
        ) => {
          calls.record('createRecordOnChain', userId, chainId, conversionIds);
          if (script.write === 'unsent') {
            throw new Error('Synthetic RPC refused the transaction.');
          }
          await onBroadcast?.(BROADCAST_HASH);
          if (script.write === 'rejected') {
            throw new ChainRecordRejectedError(
              'The chain-record transaction did not settle successfully.',
            );
          }
          if (script.write === 'unknown') {
            throw new ChainRecordOutcomeUnknownError(
              'The chain-record transaction outcome could not be confirmed.',
            );
          }
          return RECORD_HASH;
        }) as never);
      const receipt = jest
        .spyOn(service, 'getChainRecordReceiptState')
        .mockImplementation((async (chainId: number, hash: string) => {
          calls.record('getChainRecordReceiptState', chainId, hash);
          if (script.receipt === 'down') {
            // What the real read throws when the RPC fails.
            throw new HttpException(
              {
                message:
                  'The chain-record transaction is still being verified. Your balance remains reserved.',
              },
              503,
            );
          }
          return script.receipt;
        }) as never);
      return {
        mockRestore() {
          receipt.mockRestore();
          write.mockRestore();
          read.mockRestore();
        },
      };
    },
  };
})();

const OUTSIDE = callLog();

/** An analytics property that hashes an id with the environment's key. */
const HASHED = new Set(['withdrawal_id_hash']);
const withoutHashes = (properties: unknown): unknown =>
  properties && typeof properties === 'object'
    ? Object.fromEntries(
        Object.entries(properties as Row).map(([key, value]) => [
          key,
          HASHED.has(key) ? '<hash>' : value,
        ]),
      )
    : properties;

const NOTIFICATION_STAND_IN = {
  dispatch: async (input: unknown) => {
    OUTSIDE.record('NotificationService.dispatch', input);
  },
};
const OPS_ALERT_STAND_IN = {
  dispatch: async (input: unknown) => {
    OUTSIDE.record('OpsAlertService.dispatch', input);
  },
};
const ANALYTICS_STAND_IN = {
  capture: async (event: string, actor: unknown, properties: unknown) => {
    OUTSIDE.record(
      'AnalyticsService.capture',
      event,
      actor,
      withoutHashes(properties),
    );
  },
};

// ── The module ───────────────────────────────────────────────────────────

const unused = {};
const unusedModels = [
  Offer.name,
  Conversion.name,
  RewardList.name,
  Quest.name,
  WithdrawMethod.name,
  UserMyCashback.name,
  WithdrawFeeCoupon.name,
  WithdrawFeeCouponRedemption.name,
  WalletAdjustment.name,
  RewardKeyRefusal.name,
  RewardKeyRelease.name,
].map((name) => ({ provide: getModelToken(name), useValue: unused }));
const unusedServices = [
  InvolveService,
  PointService,
  UserContactOtpService,
  AdminMemberErasureService,
  ReauthProofService,
].map((token) => ({ provide: token, useValue: unused }));

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      {
        name: GoGoPassBenefitRedemption.name,
        schema: GoGoPassBenefitRedemptionSchema,
      },
      { name: Membership.name, schema: MembershipSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
    RevenueCatConfigurationModule,
    CountriesModule,
    MarketAvailabilityModule,
  ],
  controllers: [WithdrawController],
  providers: [
    WithdrawService,
    WITHDRAW_STORE_PORT_PROVIDER,
    WITHDRAW_READ_PORT_PROVIDER,
    AdminActivityService,
    // #7389: AdminActivityService writes through this port.
    ADMIN_ACTIVITY_PORT_PROVIDER,
    { provide: NotificationService, useValue: NOTIFICATION_STAND_IN },
    { provide: OpsAlertService, useValue: OPS_ALERT_STAND_IN },
    { provide: AnalyticsService, useValue: ANALYTICS_STAND_IN },
    ...unusedModels,
    ...unusedServices,
  ],
})
class WithdrawOnChainRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The GoGoPass tier and product the RevenueCat options are booted with. */
const TIER = fixedId(0xff, 1);
const PRODUCT = 'synthetic.gogopass.monthly';

// ── Seeds ────────────────────────────────────────────────────────────────

const STAMP = at('2099-01-01T05:00:00.000Z');
const ROW_STAMP = at('2099-11-10T05:00:00.000Z');

/** A member who signs in with the MiniPay wallet `w` (and holds it). */
function minipay(n: number, w: string, extra: Row = {}): Row {
  return member(n, { id_firebase: `minipay:${w}`, address: w, ...extra });
}

function member(n: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: memberId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    username: `Synthetic Member ${n}`,
    email: `member.${n}@example.invalid`,
    market: 'TH',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  });
}

/** Member `n`'s MiniPay wallet: `0x` and the byte `an` forty times. */
const own = (n: number) => wallet(`a${n.toString(16)}`);
/** The same wallet with its EIP-55 capitals, as the signature stores it. */
const checksummed = (n: number) => ethers.getAddress(own(n));
const W = { other: wallet('b1') };

/** The step a fixed signature seed is made for (its expiry is that step's). */
const RETRY_STEP = 101;
const SPENT_RETRY_STEP = 102;
const INSIDE_GRACE_STEP = 104;

/** The body of a signature request from member `n` at step `step`. */
function signBody(n: number, step: number, extra: Row = {}): Row {
  return absentKeysOut({
    userid: hex(n),
    userAddress: own(n),
    totalCashbackAmount: '12.5',
    conversionIdHashes: ['1001', '1002'],
    expireAt: String(stepSeconds(step) + 300),
    chain: CELO_CHAIN_ID,
    ...extra,
  });
}

/** What the service binds a signature request to (its effect hash). */
function signatureEffect(n: number, step: number): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        address: checksummed(n).toLowerCase(),
        amount: '12500000',
        chain: CELO_CHAIN_ID,
        conversion_ids: ['1001', '1002'],
        expire_at: String(stepSeconds(step) + 300),
      }),
    )
    .digest('hex');
}

/** What the service binds an on-chain `Idempotency-Key` to. */
function createEffect(effect: {
  address?: string;
  amount_net: number;
  conversion_ids: number[];
  currency: string;
  tx_hash?: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        address: effect.address ?? '',
        amount_net: effect.amount_net,
        chain: CELO_CHAIN_ID,
        conversion_ids: effect.conversion_ids,
        currency: effect.currency,
        method: 'on_chain',
        tx_hash: effect.tx_hash ?? '',
      }),
    )
    .digest('hex');
}

/** A synthetic stored signature (never checked by the code under record). */
const STORED_SIGNATURE = `0x${'ab'.repeat(65)}`;

/** A signature reservation of member `owner`: pending, slot active. */
function signatureRow(n: number, owner: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: withdrawalId(n),
    user_id: memberId(owner),
    market: 'TH',
    status: 'pending',
    address: checksummed(owner),
    tx_hash: '',
    tx_hash_record: '',
    percent_fee: 0,
    amount_total: 12.5,
    amount_net: 12.5,
    method: 'on_chain_signature',
    currency: 'USD',
    conversion_id: [1001, 1002],
    mycashback_id: [],
    chain: String(CELO_CHAIN_ID),
    idempotency_key: `signature:synthetic-${n}`,
    idempotency_effect_hash: `synthetic-${n}`,
    chain_record_state: 'reserved',
    authorization_expires_at: at('2099-12-01T00:00:00.000Z'),
    authorization_state: 'issued',
    authorization_request_hash: `synthetic-${n}`,
    authorization_signature: STORED_SIGNATURE,
    authorization_amount_atomic: '12500000',
    authorization_conversion_hash: ethers.ZeroHash,
    authorization_chain_id: CELO_CHAIN_ID,
    authorization_contract: CELO_CONTRACT,
    authorization_slot_active: true,
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
    __v: 0,
    ...extra,
  });
}

/** Member 15's on-chain command body: conversion 3001 for 5 USDT. */
const REPLAYED = {
  conversion_ids: [3001],
  amount_net: 5,
  chain: CELO_CHAIN_ID,
  currency: 'USDT',
};
const REPLAYED_EFFECT = createEffect(REPLAYED);

/** A command of member 15 kept under `key`: reserved, never sent. */
function commandRow(n: number, key: string, extra: Row = {}): Row {
  return absentKeysOut({
    _id: withdrawalId(n),
    user_id: memberId(15),
    market: 'TH',
    status: 'pending',
    address: '',
    account_name: '',
    bank_name: '',
    account_number: '',
    tx_hash: '',
    tx_hash_record: '',
    percent_fee: 0,
    amount_total: 5,
    amount_net: 5,
    method: 'on_chain',
    currency: 'USDT',
    conversion_id: [3001],
    rate: 0,
    mycashback_id: [],
    mycashback_companion_amount: 0,
    idempotency_key: key,
    idempotency_effect_hash: REPLAYED_EFFECT,
    chain_record_state: 'reserved',
    chain_record_chain_id: CELO_CHAIN_ID,
    chain_record_attempts: 0,
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
    __v: 0,
    ...extra,
  });
}

const HASH = {
  used: txHash('e2'),
  fresh: txHash('f1'),
  broadcast: txHash('d4'),
  recorded: txHash('d0'),
};

const USERS: Row[] = [
  minipay(1, own(1)),
  // 2: signs in with Firebase, not a MiniPay wallet.
  member(2),
  minipay(3, own(3), { wallet_frozen: true }),
  minipay(4, own(4), { merged_into_user_id: memberId(1) }),
  minipay(5, own(5), { market: 'VN' }),
  // 6: holds an issued signature (row 60).
  minipay(6, own(6)),
  // 7: holds a signature already recorded on chain (row 70).
  minipay(7, own(7)),
  // 8: holds a signature expired past the grace on Celo (row 80).
  minipay(8, own(8)),
  // 9: holds a signature expired on a chain not configured (row 90).
  minipay(9, own(9)),
  // 10: holds a signature expired inside the grace (row 100).
  minipay(10, own(10)),
  // 11: holds the issued signature step 101 asks for again (row 110).
  minipay(11, own(11)),
  // 12: holds a submitted command under step 102's key (row 120).
  minipay(12, own(12)),
  // 13: a pending bank transfer reserves conversion 1002 (row 130).
  minipay(13, own(13)),
  // 14: its stored address names another wallet than its sign-in.
  minipay(14, own(14), { address: W.other }),
  // 15: the on-chain commands the retries replay (rows 150 to 156).
  member(15),
];

/** The fee document the MyCashback half reads. */
const FEE: Row = {
  _id: fixedId(0x4c, 1),
  system: 10,
  store: 5,
  fee_withdraw_thb: 20,
  minimum_withdraw_thb: 100,
  fee_withdraw_usd: 0.5,
  minimum_withdraw_usd: 5,
  max_cap: 100,
  createdAt: STAMP,
  updatedAt: STAMP,
};

const WITHDRAWALS: Row[] = [
  signatureRow(60, 6),
  signatureRow(70, 7, { authorization_state: 'executed_unclaimed' }),
  signatureRow(80, 8, {
    conversion_id: [2001, 2002],
    authorization_expires_at: at('2099-11-01T00:00:00.000Z'),
  }),
  signatureRow(90, 9, {
    chain: '56',
    authorization_chain_id: 56,
    authorization_expires_at: at('2099-11-01T00:00:00.000Z'),
  }),
  // 100: expired five minutes before step 104, inside the ten-minute grace.
  signatureRow(100, 10, {
    authorization_expires_at: new Date(
      (stepSeconds(INSIDE_GRACE_STEP) - 300) * 1000,
    ),
  }),
  signatureRow(110, 11, {
    idempotency_key: `signature:${signatureEffect(11, RETRY_STEP)}`,
    idempotency_effect_hash: signatureEffect(11, RETRY_STEP),
    authorization_request_hash: signatureEffect(11, RETRY_STEP),
    authorization_expires_at: new Date((stepSeconds(RETRY_STEP) + 300) * 1000),
  }),
  signatureRow(120, 12, {
    idempotency_key: `signature:${signatureEffect(12, SPENT_RETRY_STEP)}`,
    idempotency_effect_hash: signatureEffect(12, SPENT_RETRY_STEP),
    authorization_request_hash: signatureEffect(12, SPENT_RETRY_STEP),
    authorization_expires_at: new Date(
      (stepSeconds(SPENT_RETRY_STEP) + 300) * 1000,
    ),
    authorization_state: 'submitted',
    authorization_slot_active: false,
    tx_hash: txHash('c2'),
  }),
  absentKeysOut({
    _id: withdrawalId(130),
    user_id: memberId(13),
    market: 'TH',
    status: 'pending',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 100,
    amount_net: 80,
    conversion_id: [1002],
    mycashback_id: [],
    tx_hash: '',
    tx_hash_record: '',
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
  }),
  commandRow(150, 'recorded-key-recorded', {
    tx_hash_record: HASH.recorded,
    chain_record_state: 'recorded',
    chain_record_attempts: 1,
    chain_record_confirmed_at: at('2099-11-10T05:05:00.000Z'),
  }),
  commandRow(151, 'recorded-key-failed', {
    status: 'rejected',
    chain_record_state: 'failed',
    chain_record_attempts: 1,
    flag_reason: 'on_chain_record_failed',
  }),
  commandRow(152, 'recorded-key-reserved'),
  commandRow(153, 'recorded-key-processing', {
    chain_record_state: 'processing',
    chain_record_attempts: 1,
    chain_record_lease_owner: 'another-worker',
    chain_record_lease_until: at('2099-12-01T00:00:00.000Z'),
  }),
  // 154: broadcast; its MyCashback half (155) and a GoGoPass waiver ride on it.
  commandRow(154, 'recorded-key-broadcast', {
    chain_record_state: 'broadcast',
    chain_record_attempts: 1,
    chain_record_broadcast_hash: HASH.broadcast,
    chain_record_broadcast_at: at('2099-11-10T05:05:00.000Z'),
    mycashback_companion_amount: 2,
  }),
  absentKeysOut({
    ...commandRow(155, '', {
      amount_total: 2,
      amount_net: 2,
      conversion_id: [],
      mycashback_id: [fixedId(0x4e, 1)],
      idempotency_key: undefined,
      idempotency_effect_hash: undefined,
      chain_record_state: undefined,
      chain_record_chain_id: undefined,
      chain_record_attempts: undefined,
      mycashback_companion_amount: undefined,
    }),
    parent_withdraw_id: withdrawalId(154),
  }),
  // 156: its lease ran out with no broadcast hash.
  commandRow(156, 'recorded-key-stale', {
    chain_record_state: 'processing',
    chain_record_attempts: 1,
    chain_record_lease_owner: 'another-worker',
    chain_record_lease_until: at('2099-11-01T00:00:00.000Z'),
  }),
  // 160: another member's paid withdrawal holds HASH.used.
  absentKeysOut({
    _id: withdrawalId(160),
    user_id: memberId(2),
    market: 'TH',
    status: 'paid',
    method: 'on_chain',
    currency: 'USDT',
    amount_total: 5,
    amount_net: 5,
    conversion_id: [4001],
    mycashback_id: [],
    tx_hash: HASH.used,
    tx_hash_record: '',
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
  }),
];

const BENEFITS: Row[] = [
  {
    _id: fixedId(0x4d, 1),
    user_id: memberId(15),
    membership_id: fixedId(0x4d, 2),
    withdraw_id: withdrawalId(154),
    benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
    period_start: at('2099-11-01T00:00:00.000Z'),
    period_end: at('2099-12-01T00:00:00.000Z'),
    slot: 1,
    base_fee: 0.5,
    discount_amount: 0.5,
    final_fee: 0,
    policy_version: 'gogopass-v1',
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
  },
];

const paused = (market: string): Row => ({
  market,
  withdrawals_enabled: false,
  updated_at: STAMP,
  updated_by: 'synthetic-admin',
});

// ── Steps ────────────────────────────────────────────────────────────────

type Fail = {
  model: string;
  method: string;
  nth?: number;
  how?: 'exec' | 'call' | 'reject';
};
type Opts = {
  /** The caller: a member number, or the `sub` the session carries. */
  as?: number | string;
  env?: Record<string, string | undefined>;
  gate?: Gate;
  myCashback?: MyCashback;
  onChain?: OnChain;
  write?: Write;
  receipt?: Receipt;
  availability?: Row[];
  fail?: Fail;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const sign = (body: Row): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw/signature',
  body,
});

/** The on-chain body member 1 sends: conversions 1001 and 1002, 12.5 USDT. */
const CREATE = {
  conversion_ids: [1001, 1002],
  amount_net: 12.5,
  chain: CELO_CHAIN_ID,
  currency: 'USDT',
};
const create = (
  key: string | null,
  extra: Row = {},
  body: Row = CREATE,
): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw',
  ...(key === null ? {} : { headers: { 'idempotency-key': key } }),
  body: absentKeysOut({ ...body, ...extra }),
});
/** Member 15's retry of the command kept under `key`. */
const retry = (key: string, extra: Row = {}) => create(key, extra, REPLAYED);
/** Member 6's submission of its issued signature (row 60). */
const SIGNED = { ...CREATE, tx_hash: HASH.fresh };

const fails = (
  model: string,
  method: string,
  nth = 1,
  how: Fail['how'] = 'exec',
): Opts => ({ fail: { model, method, nth, how } });

const SIGN_STEPS: Step[] = [
  [
    '100-member-gets-a-signature-for-its-two-conversions',
    sign(signBody(1, 100)),
  ],
  [
    '101-same-request-while-the-signature-is-live-is-the-same-signature',
    sign(signBody(11, RETRY_STEP)),
    { as: 11 },
  ],
  [
    '102-same-request-after-the-signature-was-submitted-is-a-conflict',
    sign(signBody(12, SPENT_RETRY_STEP)),
    { as: 12 },
  ],
  [
    '103-member-holding-an-issued-signature-is-a-conflict',
    sign(signBody(6, 103)),
    { as: 6 },
  ],
  [
    '104-signature-expired-inside-the-grace-is-still-active',
    sign(signBody(10, INSIDE_GRACE_STEP)),
    { as: 10 },
  ],
  [
    '105-expired-signature-recorded-on-chain-is-held-for-review',
    sign(signBody(8, 105)),
    { as: 8, onChain: ['2001', '2002'] },
  ],
  [
    '106-expired-signature-not-on-chain-is-held-for-review',
    sign(signBody(8, 106)),
    { as: 8, onChain: [] },
  ],
  [
    '107-expired-signature-partly-on-chain-is-held-for-review',
    sign(signBody(8, 107)),
    { as: 8, onChain: ['2001'] },
  ],
  [
    '108-expired-signature-on-a-chain-not-configured-is-held',
    sign(signBody(9, 108)),
    { as: 9 },
  ],
  [
    '109-settlements-switched-off-are-refused-before-any-read',
    sign(signBody(1, 109)),
    { env: { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' } },
  ],
  [
    '110-signature-for-another-member-is-refused',
    sign(signBody(1, 110, { userid: hex(2) })),
  ],
  [
    '111-session-whose-id-is-not-an-id-is-refused',
    sign(signBody(1, 111, { userid: 'not-an-id' })),
    { as: 'not-an-id' },
  ],
  [
    '112-member-with-no-account-is-refused',
    sign(signBody(99, 112, { userAddress: own(1) })),
    { as: 99 },
  ],
  ['113-frozen-wallet-is-refused', sign(signBody(3, 113)), { as: 3 }],
  [
    '114-market-paused-by-its-availability-row-is-refused',
    sign(signBody(5, 114)),
    { as: 5, availability: [paused('VN')] },
  ],
  [
    '115-member-not-signing-in-with-minipay-is-refused',
    sign(signBody(2, 115, { userAddress: own(1) })),
    { as: 2 },
  ],
  [
    '116-another-wallet-is-refused',
    sign(signBody(1, 116, { userAddress: W.other })),
  ],
  [
    '117-wallet-with-its-capitals-is-the-same-wallet',
    sign(signBody(1, 117, { userAddress: checksummed(1) })),
  ],
  [
    '118-member-whose-stored-address-is-another-wallet-is-refused',
    sign(signBody(14, 118)),
    { as: 14 },
  ],
  ['119-chain-not-supported-is-refused', sign(signBody(1, 119, { chain: 1 }))],
  [
    '120-chain-not-configured-is-unavailable',
    sign(signBody(1, 120, { chain: 56 })),
    { env: { CHAIN_ID_WITHDRAW_BNB: '56' } },
  ],
  [
    '121-expiry-over-ten-minutes-away-is-refused',
    sign(signBody(1, 121, { expireAt: String(stepSeconds(121) + 601) })),
  ],
  [
    '122-expiry-under-thirty-seconds-away-is-refused-inside-the-lock',
    sign(signBody(1, 122, { expireAt: String(stepSeconds(122) + 29) })),
  ],
  [
    '123-amount-with-seven-decimals-is-refused',
    sign(signBody(1, 123, { totalCashbackAmount: '12.5000001' })),
  ],
  [
    '124-amount-of-zero-is-refused',
    sign(signBody(1, 124, { totalCashbackAmount: '0' })),
  ],
  [
    '125-amount-that-is-not-a-number-is-refused-by-the-body-check',
    sign(signBody(1, 125, { totalCashbackAmount: '-12.5' })),
  ],
  [
    '126-no-conversion-is-refused-by-the-body-check',
    sign(signBody(1, 126, { conversionIdHashes: [] })),
  ],
  [
    '127-conversions-not-in-the-balance-are-a-conflict',
    sign(signBody(1, 127, { conversionIdHashes: ['1001', '1003'] })),
  ],
  [
    '128-conversion-already-on-chain-is-not-available',
    sign(signBody(1, 128)),
    { onChain: ['1002'] },
  ],
  [
    '129-conversion-reserved-by-another-withdrawal-is-not-available',
    sign(signBody(13, 129)),
    { as: 13 },
  ],
  [
    '130-amount-other-than-the-balance-is-a-conflict',
    sign(signBody(1, 130, { totalCashbackAmount: '12' })),
  ],
  [
    '131-balance-with-six-decimals-is-signed-exactly',
    sign(signBody(1, 131, { totalCashbackAmount: '12.345678' })),
    { gate: { netAmount: 12.345678 } },
  ],
  [
    '132-one-millionth-off-the-balance-is-a-conflict',
    sign(signBody(1, 132, { totalCashbackAmount: '12.345679' })),
    { gate: { netAmount: 12.345678 } },
  ],
  [
    '133-chain-read-failing-is-unavailable-inside-the-lock',
    sign(signBody(1, 133)),
    { onChain: 'down' },
  ],
  [
    '134-balance-gate-refusing-with-a-code-is-the-answer',
    sign(signBody(1, 134)),
    { gate: gateRefusesRates },
  ],
  ['135-merged-member-is-refused', sign(signBody(4, 135)), { as: 4 }],
  [
    '136-signing-key-not-configured-is-a-server-error',
    sign(signBody(1, 136)),
    { env: { PRIVATE_KEY_WITHDRAW: undefined } },
  ],
  [
    '137-the-write-failing-rolls-back-and-is-a-server-error',
    sign(signBody(1, 137)),
    fails(Withdraw.name, 'create', 1, 'reject'),
  ],
  [
    '138-the-member-lock-failing-is-a-server-error',
    sign(signBody(1, 138)),
    fails(User.name, 'findOneAndUpdate'),
  ],
  [
    '139-the-member-read-failing-is-a-server-error',
    sign(signBody(1, 139)),
    fails(User.name, 'findById'),
  ],
];

const CREATE_STEPS: Step[] = [
  [
    '200-member-reserves-two-conversions-and-they-are-recorded-on-chain',
    create('k-200'),
  ],
  [
    '201-retry-of-a-recorded-command-is-the-first-answer',
    retry('recorded-key-recorded'),
    { as: 15 },
  ],
  [
    '202-same-key-with-another-amount-is-a-conflict',
    retry('recorded-key-recorded', { amount_net: 6 }),
    { as: 15 },
  ],
  [
    '203-retry-of-a-failed-command-is-a-conflict',
    retry('recorded-key-failed'),
    { as: 15 },
  ],
  [
    '204-retry-of-a-reserved-command-is-sent-now',
    retry('recorded-key-reserved'),
    { as: 15 },
  ],
  [
    '205-retry-while-another-worker-holds-the-lease-is-still-processing',
    retry('recorded-key-processing'),
    { as: 15 },
  ],
  [
    '206-retry-of-a-broadcast-whose-receipt-is-recorded-is-confirmed',
    retry('recorded-key-broadcast'),
    { as: 15, receipt: 'recorded' },
  ],
  [
    '207-retry-of-a-broadcast-whose-receipt-failed-rejects-and-releases',
    retry('recorded-key-broadcast'),
    { as: 15, receipt: 'rejected' },
  ],
  [
    '208-retry-of-a-broadcast-with-no-receipt-but-ids-on-chain-is-confirmed',
    retry('recorded-key-broadcast'),
    { as: 15, receipt: 'pending', onChain: ['3001'] },
  ],
  [
    '209-retry-of-a-broadcast-with-no-receipt-and-no-ids-is-held',
    retry('recorded-key-broadcast'),
    { as: 15, receipt: 'pending', onChain: [] },
  ],
  [
    '210-retry-of-a-broadcast-whose-receipt-read-fails-is-unavailable',
    retry('recorded-key-broadcast'),
    { as: 15, receipt: 'down' },
  ],
  [
    '211-retry-of-a-lapsed-lease-with-ids-on-chain-is-confirmed',
    retry('recorded-key-stale'),
    { as: 15, onChain: ['3001'] },
  ],
  [
    '212-retry-of-a-lapsed-lease-with-no-ids-is-held',
    retry('recorded-key-stale'),
    { as: 15, onChain: [] },
  ],
  [
    '213-retry-of-a-lapsed-lease-whose-chain-read-fails-is-unavailable',
    retry('recorded-key-stale'),
    { as: 15, onChain: 'down' },
  ],
  ['220-no-key-and-no-hash-is-refused', create(null)],
  [
    '221-hash-without-a-key-is-its-own-key',
    create(null, { tx_hash: HASH.fresh }),
  ],
  ['222-key-with-a-space-inside-is-refused', create('k 222')],
  ['223-key-of-129-characters-is-refused', create('k'.repeat(129))],
  [
    '224-key-in-the-account-closure-space-is-refused',
    create('account-closure:224'),
  ],
  ['225-no-conversion-is-refused', create('k-225', { conversion_ids: [] })],
  [
    '226-bank-transfer-method-is-refused',
    create('k-226', { method: 'bank_transfer' }),
  ],
  [
    '227-manual-minipay-method-is-refused',
    create('k-227', { method: 'MiniPay_Manual' }),
  ],
  ['228-chain-not-supported-is-refused', create('k-228', { chain: 1 })],
  [
    '229-chain-not-configured-is-unavailable',
    create('k-229', { chain: 56 }),
    { env: { CHAIN_ID_WITHDRAW_BNB: '56' } },
  ],
  [
    '230-settlements-switched-off-are-refused-before-any-read',
    create('k-230'),
    { env: { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' } },
  ],
  [
    '231-withdrawal-requests-switched-off-are-refused',
    create('k-231'),
    { env: { WITHDRAWAL_REQUESTS_ENABLED: 'false' } },
  ],
  ['232-member-with-no-account-is-refused', create('k-232'), { as: 99 }],
  [
    '233-market-paused-by-its-availability-row-is-refused',
    create('k-233'),
    { as: 5, availability: [paused('VN')] },
  ],
  [
    '234-minipay-member-naming-another-wallet-is-refused',
    create('k-234', { address: W.other }),
  ],
  [
    '235-minipay-member-naming-its-wallet-in-capitals-is-reserved',
    create('k-235', { address: checksummed(1) }),
  ],
  [
    '236-member-not-signing-in-with-minipay-naming-a-wallet-is-refused',
    create('k-236', { address: own(2) }),
    { as: 2 },
  ],
  [
    '237-member-not-signing-in-with-minipay-naming-no-wallet-is-reserved',
    create('k-237'),
    { as: 2 },
  ],
  [
    '238-amount-over-the-balance-is-refused',
    create('k-238', { amount_net: 12.6 }),
  ],
  [
    '239-amount-equal-to-a-six-decimal-balance-is-reserved',
    create('k-239', { amount_net: 12.345678 }),
    { gate: { netAmount: 12.345678 } },
  ],
  [
    '240-one-millionth-over-a-six-decimal-balance-is-refused',
    create('k-240', { amount_net: 12.345679 }),
    { gate: { netAmount: 12.345678 } },
  ],
  [
    '241-amount-with-seven-decimals-is-refused-by-the-body-check',
    create('k-241', { amount_net: 12.1234567 }),
  ],
  [
    '242-thb-is-checked-against-the-thb-balance',
    create('k-242', { currency: 'THB', amount_net: 400 }),
  ],
  [
    '243-conversion-not-in-the-balance-is-a-conflict',
    create('k-243', { conversion_ids: [1001, 1004] }),
  ],
  [
    '244-conversion-reserved-by-another-withdrawal-is-a-conflict',
    create('k-244'),
    { as: 13 },
  ],
  [
    '245-hash-recorded-on-another-withdrawal-is-a-conflict',
    create('k-245', { tx_hash: HASH.used }),
  ],
  [
    '246-hash-in-capitals-recorded-on-another-withdrawal-is-a-conflict',
    create('k-246', { tx_hash: HASH.used.toUpperCase().replace('0X', '0x') }),
  ],
  ['247-frozen-wallet-is-refused-at-the-lock', create('k-247'), { as: 3 }],
  ['248-merged-member-is-refused', create('k-248'), { as: 4 }],
  [
    '249-balance-gate-refusing-with-a-code-is-the-answer',
    create('k-249'),
    { gate: gateRefusesRates },
  ],
  [
    '260-issued-signature-is-submitted-with-its-hash-and-recorded',
    create(null, SIGNED),
    { as: 6 },
  ],
  [
    '261-issued-signature-without-its-hash-is-a-conflict',
    create('k-261'),
    { as: 6 },
  ],
  [
    '262-issued-signature-with-another-amount-is-a-conflict',
    create(null, { ...SIGNED, amount_net: 12 }),
    { as: 6 },
  ],
  [
    '263-issued-signature-with-other-conversions-is-a-conflict',
    create(null, { ...SIGNED, conversion_ids: [1001] }),
    { as: 6 },
  ],
  [
    '264-issued-signature-to-another-wallet-is-a-conflict',
    create(null, { ...SIGNED, address: W.other }),
    { as: 6 },
  ],
  [
    '265-issued-signature-with-a-hash-recorded-elsewhere-is-a-conflict',
    create(null, { ...SIGNED, tx_hash: HASH.used }),
    { as: 6 },
  ],
  [
    '266-issued-signature-in-thb-is-a-conflict',
    create(null, { ...SIGNED, currency: 'THB' }),
    { as: 6 },
  ],
  [
    '267-signature-already-on-chain-is-submitted-as-recorded',
    create(null, SIGNED),
    { as: 7 },
  ],
  [
    '268-issued-signature-with-a-key-header-keeps-that-key',
    create('k-268', SIGNED),
    { as: 6 },
  ],
  [
    '269-issued-signature-with-a-mycashback-half-is-refused-as-not-thb',
    create(null, { ...SIGNED, include_mycashback: true }),
    {
      as: 6,
      myCashback: {
        availableTHB: 40,
        availableUSD: 1.2,
        conversionIdMyCashback: [fixedId(0x4e, 2).toHexString()],
      },
    },
  ],
  [
    '270-chain-record-rejected-rejects-the-reservation',
    create('k-270'),
    { write: 'rejected' },
  ],
  [
    '271-chain-record-rejected-with-a-payout-hash-keeps-the-reservation',
    create('k-271', { tx_hash: HASH.fresh }),
    { write: 'rejected' },
  ],
  [
    '272-chain-record-outcome-unknown-after-the-broadcast-is-unavailable',
    create('k-272'),
    { write: 'unknown' },
  ],
  [
    '273-chain-record-not-sent-is-unavailable',
    create('k-273'),
    { write: 'unsent' },
  ],
  [
    '274-mycashback-half-on-a-dollar-request-is-refused',
    create('k-274', { include_mycashback: true }),
    {
      myCashback: {
        availableTHB: 40,
        availableUSD: 1.2,
        conversionIdMyCashback: [fixedId(0x4e, 2).toHexString()],
      },
    },
  ],
  [
    '275-mycashback-half-on-a-thb-request-is-booked',
    create('k-275', {
      currency: 'THB',
      amount_net: 100,
      include_mycashback: true,
    }),
    {
      myCashback: {
        availableTHB: 40,
        availableUSD: 1.2,
        conversionIdMyCashback: [fixedId(0x4e, 2).toHexString()],
      },
    },
  ],
  [
    '276-the-reservation-write-failing-rolls-back-and-is-a-server-error',
    create('k-276'),
    fails(Withdraw.name, 'create', 1, 'reject'),
  ],
  [
    '277-the-member-lock-failing-is-a-server-error',
    create('k-277'),
    fails(User.name, 'findOneAndUpdate'),
  ],
  [
    '278-the-spent-key-read-failing-is-a-server-error',
    create('k-278'),
    fails(Withdraw.name, 'findOne'),
  ],
  [
    '279-the-evidence-write-failing-after-the-record-is-a-server-error',
    create('k-279'),
    fails(Withdraw.name, 'findOneAndUpdate', 3),
  ],
];

const STEPS: Step[] = [...SIGN_STEPS, ...CREATE_STEPS];

const SEEDED = [
  User.name,
  Withdraw.name,
  FeeRate.name,
  GoGoPassBenefitRedemption.name,
];

describeLocalMongo(
  'withdraw signature and on-chain create, recorded responses (#6405 Part 23b)',
  () => {
    jest.setTimeout(120_000);
    const caller: Row = {};
    let side: Connection | undefined;
    const sideConnection = () => side!;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const seeded = () => SEEDED.map(collectionOf);
    const activity = () => collectionOf(AdminActivityEvent.name);
    const commands = wireCommands(
      () => connection(),
      () => [...seeded(), activity()],
    );

    const { replay, connection, nestApp } = useRecordedApp(
      'withdraw-on-chain',
      baseMongoUri!,
      {
        modules: [AdminGuardAccountsModule, WithdrawOnChainRecordedModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          PlayIntegrityGuard,
          RateLimitGuard,
          AuthAdminGuard,
          RolesGuard,
        ],
        user: caller,
        mongo: { monitorCommands: true },
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
        env: {
          MINIPAY_ENABLED: 'true',
          WITHDRAWALS_ENABLED: undefined,
          WITHDRAWAL_REQUESTS_ENABLED: undefined,
          WITHDRAWAL_SETTLEMENTS_ENABLED: undefined,
          PRIVATE_KEY_WITHDRAW: SIGNING_KEY,
          CHAIN_ID_WITHDRAW_CELO: String(CELO_CHAIN_ID),
          CONTRACT_WITHDRAW_ADDRESS_CELO: CELO_CONTRACT,
          RPC_URL_CELO: 'http://celo-rpc.invalid',
          CHAIN_ID_WITHDRAW_POLYGON: undefined,
          CONTRACT_WITHDRAW_ADDRESS_POLYGON: undefined,
          RPC_URL_POLYGON: undefined,
          CHAIN_ID_WITHDRAW_BNB: undefined,
          CONTRACT_WITHDRAW_ADDRESS_BNB: undefined,
          RPC_URL_BNB: undefined,
          CHAIN_ID_WITHDRAW_SONIC: undefined,
          CONTRACT_WITHDRAW_ADDRESS_SONIC: undefined,
          RPC_URL_SONIC: undefined,
          WITHDRAW_PAYOUT_VALIDATION: undefined,
          CRON_ENABLED: undefined,
          REVENUECAT_ENTITLEMENTS_ENABLED: undefined,
          REVENUECAT_ENTITLEMENT_ID: undefined,
          REVENUECAT_GOGOPASS_TIER_ID: TIER.toHexString(),
          REVENUECAT_GOGOPASS_PRODUCT_IDS: PRODUCT,
          REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
          REVENUECAT_GOGOPASS_PILOT_USER_IDS: undefined,
          REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT: undefined,
        },
        newRowsIn: [],
        effects: {
          commands,
          rows: rowChanges(sideConnection, seeded),
          admin_activity_events: newRowsVia(sideConnection, activity),
          logs: everyLogEffect(),
          balanceGate: balanceGate.calls,
          chain: chainRpc.calls,
          outside: OUTSIDE.source,
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // Every index exists before a seed, so a row the real collections could
      // not hold is refused here, and no collection is first made inside a
      // transaction.
      for (const model of [
        ...SEEDED,
        Membership.name,
        AdminActivityEvent.name,
      ]) {
        await connection().model(model).createIndexes();
      }
      // The GoGoPass storage is ready, as the controlled migration leaves it.
      for (const required of GOGOPASS_REQUIRED_INDEXES) {
        try {
          await connection()
            .collection(required.collection)
            .createIndex(required.key as Record<string, 1 | -1>, {
              name: required.name,
              ...(required.unique ? { unique: true } : {}),
              ...(required.partialFilterExpression
                ? {
                    partialFilterExpression: {
                      ...required.partialFilterExpression,
                    },
                  }
                : {}),
            });
        } catch (error) {
          // A schema index with an accepted name already holds the key.
          if (![85, 86].includes((error as { code?: number }).code ?? 0)) {
            throw error;
          }
        }
      }
      await nestApp().get(GoGoPassIndexReadinessService).assertReady();
      await warmPool(connection());
    });

    afterAll(async () => {
      await side?.close();
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it('builds each signature request at its own step', () => {
      for (const [name, req] of SIGN_STEPS) {
        const step = Number.parseInt(name, 10);
        const expiry = Number((req.body as Row).expireAt);
        expect(expiry - stepSeconds(step)).toBeGreaterThanOrEqual(29);
        expect(expiry - stepSeconds(step)).toBeLessThanOrEqual(601);
      }
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      setStepClock(name, STEP_CLOCK);
      const seeds: Array<[string, Row[]]> = [
        [User.name, USERS],
        [Withdraw.name, WITHDRAWALS],
        [FeeRate.name, [FEE]],
        [GoGoPassBenefitRedemption.name, BENEFITS],
      ];
      for (const [model, rows] of seeds) {
        await replaceRows(side!, collectionOf(model), rows);
      }
      await replaceRows(side!, activity(), []);
      await replaceRows(
        side!,
        collectionOf(MarketAvailabilityEntry.name),
        opts.availability ?? [],
      );
      pinObjectIds();
      resetUuids();
      const as: Row = {
        sub: typeof opts.as === 'string' ? opts.as : hex(opts.as ?? 1),
      };
      const service = nestApp().get(WithdrawService);
      const gate = balanceGate.install(service, opts.gate, opts.myCashback);
      const chain = chainRpc.install(service, opts);
      const fail = opts.fail;
      const spy = fail
        ? fail.how === 'call'
          ? failCalls(connection().model(fail.model), fail.method, [
              fail.nth ?? 1,
            ])
          : fail.how === 'reject'
            ? rejectCalls(connection().model(fail.model), fail.method, [
                fail.nth ?? 1,
              ])
            : rejectAtExec(connection().model(fail.model), fail.method, [
                fail.nth ?? 1,
              ])
        : undefined;
      try {
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, as, () => replay(name, req)),
        );
      } finally {
        spy?.mockRestore();
        chain.mockRestore();
        gate.mockRestore();
      }
    });
  },
);
