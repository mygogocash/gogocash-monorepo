import { randomBytes } from 'node:crypto';

import {
  DEFAULT_WITHDRAW_MARKET,
  countryByIso2,
  isPayoutRailAllowedForMarket,
  parseIso2,
  type CountryRecord,
} from '@gogocash/contracts';
import {
  SIWS_ENVIRONMENT,
  decodeStrictBase64,
  findClassicAta,
  findReceiptPda,
  payoutIdFromHex,
  renderConsentMessage,
  verifyConsentSignature,
} from '@gogocash/solana-cashback';
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Address } from '@solana/kit';
import { ClientSession, Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { CountriesService } from 'src/countries/countries.service';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { SolanaFlowHeartbeatService } from 'src/ops-alert/solana-flow-heartbeat.service';
import { User } from 'src/user/schemas/user.schema';
import { toMarket } from 'src/utils/market';

import { FeeRate } from '../schemas/feeRate.schema';
import { Withdraw } from '../schemas/withdraw.schema';
import { WithdrawBlockedError } from '../withdraw-analytics';
import { isWithdrawalRequestsEnabledForMarket } from '../withdraw-gate';
import { WithdrawTelemetryService } from '../withdraw-telemetry.service';
import { WithdrawService } from '../withdraw.service';
import {
  SOLANA_DAILY_LIMIT_PROJECTION,
  type SolanaDailyLimitResult,
  buildSolanaDailyLimitFilter,
  evaluateSolanaDailyLimit,
} from './solana-daily-limits';
import {
  checkSolanaPayoutAmountBounds,
  formatSolanaUint,
  parseSolanaThbAmountMinor,
  quoteSolanaPayoutAmounts,
  resolveSolanaFee,
  solanaMinorFromLedgerThb,
} from './solana-amounts';
import {
  evaluateSolanaAllowlist,
  type SolanaAllowlistEntryView,
  type SolanaWalletBindingView,
} from './solana-allowlist-mode';
import { decodeStrictBase58, isStrictBase58 } from './solana-base58';
import {
  SolanaChallengeChainReader,
  type SolanaChallengeChainState,
} from './solana-challenge-chain';
import { SOLANA_CLUSTER_PINS } from './solana-cluster-pins';
import {
  SOLANA_IDEMPOTENCY_KEY_PATTERN,
  decideSolanaCommandReplay,
  solanaWithdrawEffectHash,
} from './solana-command-replay';
import { isWithinSolanaConsentWindow } from './solana-consent-window';
import { quoteThbPerUsdForSolana, type SolanaFxFetch } from './solana-fx-quote';
import {
  SolanaRailGate,
  type SolanaUnavailableReason,
} from './solana-rail-gate';
import type { SolanaRailConfig } from './solana-rail-config';
import {
  SOLANA_RAIL_ENV,
  SolanaRailStatusService,
} from './solana-rail-status.service';
import { isRefusedSolanaRecipient } from './solana-recipient-rules';
import { solanaRailUnavailable, solanaRefusal } from './solana-refusal';
import {
  solanaWithdrawStatusView,
  type SolanaWithdrawStatusView,
} from './solana-withdraw-view';
import { SolanaAllowlistEntry } from './schemas/solana-allowlist.schema';
import { SolanaAtaSponsorship } from './schemas/solana-ata-sponsorship.schema';
import { SolanaWalletBinding } from './schemas/solana-wallet-binding.schema';
import { SolanaWithdrawChallenge } from './schemas/solana-withdraw-challenge.schema';

/** Clock and FX transport, injectable so specs never touch the network. */
export const SOLANA_WITHDRAW_RUNTIME = 'SOLANA_WITHDRAW_RUNTIME';
export interface SolanaWithdrawRuntime {
  now(): number;
  fxFetch: SolanaFxFetch;
}

/**
 * §7.1 step 10: "an in-process sender kick if this process is the CRON
 * owner". `SolanaSenderService` provides it (#2989): one sender tick now,
 * a no-op on a service that does not own the crons. Called only after the
 * submit committed, and it must never throw into that request.
 */
export const SOLANA_SENDER_KICK = 'SOLANA_SENDER_KICK';
export interface SolanaSenderKick {
  kick(withdrawalId: string): void;
}

/** The audit action of a verified submit (§7.1 step 9.11). */
export const SOLANA_REQUESTED_ACTION = 'withdraw.solana_requested';

/** §6.2: the only ledger currency v0 supports. */
const LEDGER_CURRENCY = 'THB';
/** §7.1 `GET config`: the watcher observation must be at most this old. */
const WATCHER_OBSERVATION_MAX_AGE_MS = 300_000;
/** §6.8: challenges are purged a day after issue. */
const CHALLENGE_PURGE_AFTER_MS = 24 * 60 * 60 * 1000;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/;

/** `GET /withdraw/solana/config` (§7.1). */
export interface SolanaWithdrawConfigView {
  readonly enabled: boolean;
  readonly unavailable_reason: SolanaUnavailableReason | null;
  readonly cluster: string | null;
  readonly program_id: string | null;
  readonly usdc_mint: string | null;
  readonly siws_domain: string | null;
  readonly siws_uri: string | null;
  readonly ledger_currency: string;
  readonly min_payout_atomic: string | null;
  readonly max_payout_atomic: string | null;
  readonly active_withdrawal_id: string | null;
}

/** `POST /withdraw/solana/challenge` 201 body (§7.1). */
export interface SolanaChallengeView {
  readonly challenge_id: string;
  readonly withdrawal_id: string;
  readonly payout_id: string;
  readonly cluster: string;
  readonly program_id: string;
  readonly usdc_mint: string;
  readonly recipient: string;
  readonly recipient_token_account: string;
  readonly ata_sponsored: boolean;
  readonly quote: {
    readonly ledger_currency: string;
    readonly requested_minor: string;
    readonly fee_minor: string;
    readonly net_minor: string;
    readonly value_minor: string;
    readonly deducted_minor: string;
    readonly remainder_minor: string;
    readonly dust_policy: string;
    readonly payout_amount_atomic: string;
    readonly fx: {
      readonly source: string;
      readonly raw: string;
      readonly thb_per_usd_e8: string;
      readonly spread_bps: number;
      readonly as_of: string;
    };
  };
  readonly message: string;
  readonly ttl_seconds: number;
  readonly issued_at: string;
  readonly expiration_time: string;
}

export type SolanaSubmitResult = {
  readonly httpStatus: 200 | 201;
  readonly body: SolanaWithdrawStatusView & { readonly reused: boolean };
};

interface MemberContext {
  readonly userId: string;
  readonly userObjectId: Types.ObjectId;
  readonly market: string | undefined;
  readonly accountName: string;
  readonly countries: readonly CountryRecord[];
}

/** The validated rail values every step needs, once the gates are open. */
interface RailTarget {
  readonly config: SolanaRailConfig;
  readonly cluster: 'devnet' | 'mainnet';
  readonly programId: string;
  readonly usdcMint: string;
  readonly vault: string;
  readonly claimAuthority: string;
  readonly feePayer: string;
}

type GateOutcome =
  | {
      readonly reason: SolanaUnavailableReason;
      readonly rail: null;
      readonly member: MemberContext | null;
    }
  | {
      readonly reason: null;
      readonly rail: RailTarget;
      readonly member: MemberContext;
    };

/** A lost burn CAS (§7.1 step 9.1): the caller repeats the replay lookup. */
const CHALLENGE_CAS_LOST = Symbol('solana_challenge_cas_lost');

type ChallengeDoc = SolanaWithdrawChallenge & { _id: Types.ObjectId };

const errorName = (error: unknown) =>
  error instanceof Error ? error.name : 'unknown';

/** The key pattern of an E11000, never its `keyValue` (§6.8, SEC-11). */
function duplicateKeyPattern(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const { code, keyPattern } = error as {
    code?: unknown;
    keyPattern?: unknown;
  };
  if (code !== 11000) return null;
  return keyPattern && typeof keyPattern === 'object'
    ? Object.keys(keyPattern).sort().join(',')
    : '';
}

function hasErrorLabel(error: unknown, label: string): boolean {
  const candidate = error as { hasErrorLabel?: (label: string) => boolean };
  return typeof candidate?.hasErrorLabel === 'function'
    ? candidate.hasErrorLabel(label) === true
    : false;
}

/** BSON binary or Buffer to bytes; lean reads return a driver `Binary`. */
function storedBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value && typeof value === 'object') {
    const binary = value as { buffer?: unknown; value?: () => unknown };
    if (binary.buffer instanceof Uint8Array) return binary.buffer;
  }
  return null;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.from(a).equals(Buffer.from(b));
}

/** §5.1: 32 CSPRNG bytes, redrawn if all zero (the program refuses 6008). */
function drawPayoutIdHex(): string {
  for (;;) {
    const bytes = randomBytes(32);
    if (bytes.some((byte) => byte !== 0)) return bytes.toString('hex');
  }
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * #2988 — the Solana USDC rail's member routes (contract v0 §7.1): config,
 * challenge, submit and status, with the §7.4 replay rule.
 *
 * Off by default: with `SOLANA_WITHDRAW_ENABLED` unset the gate answers
 * `disabled` before any member, chain or FX read, so `GET config` answers the
 * disabled shape and the challenge answers `503 disabled`. The submit keeps
 * the contract's order: its body and challenge checks (steps 2 to 7, Mongo
 * reads only) answer first, so a non-member reads the same 400 or 404 on or
 * off (SEC-12), and step 8 then answers `503 disabled` before any write.
 *
 * Money is bigint end to end (§6.1). Base58 values are compared as exact
 * strings: nothing here trims or case-folds. No RPC call runs at submit and
 * none inside a transaction. Nothing logs a wallet, a signature, the consent
 * bytes or the RPC URL.
 */
@Injectable()
export class SolanaWithdrawService {
  private readonly logger = new Logger(SolanaWithdrawService.name);

  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Withdraw.name) private readonly withdraws: Model<Withdraw>,
    @InjectModel(FeeRate.name) private readonly feeRates: Model<FeeRate>,
    @InjectModel(SolanaWithdrawChallenge.name)
    private readonly challenges: Model<SolanaWithdrawChallenge>,
    @InjectModel(SolanaWalletBinding.name)
    private readonly bindings: Model<SolanaWalletBinding>,
    @InjectModel(SolanaAtaSponsorship.name)
    private readonly sponsorships: Model<SolanaAtaSponsorship>,
    @InjectModel(SolanaAllowlistEntry.name)
    private readonly allowlist: Model<SolanaAllowlistEntry>,
    private readonly withdrawService: WithdrawService,
    private readonly telemetry: WithdrawTelemetryService,
    private readonly adminActivity: AdminActivityService,
    private readonly gate: SolanaRailGate,
    private readonly railStatus: SolanaRailStatusService,
    private readonly chain: SolanaChallengeChainReader,
    private readonly heartbeat: SolanaFlowHeartbeatService,
    private readonly countriesService: CountriesService,
    private readonly marketAvailability: MarketAvailabilityService,
    @Inject(SOLANA_RAIL_ENV) private readonly env: NodeJS.ProcessEnv,
    @Inject(SOLANA_WITHDRAW_RUNTIME)
    private readonly runtime: SolanaWithdrawRuntime,
    @Inject(SOLANA_SENDER_KICK) private readonly senderKick: SolanaSenderKick,
  ) {}

  // ---------------------------------------------------------------------------
  // GET /withdraw/solana/config
  // ---------------------------------------------------------------------------

  async getConfig(userId: string): Promise<SolanaWithdrawConfigView> {
    const userObjectId = this.userObjectId(userId);
    // Returned in every shape, even disabled and paused, so the app can
    // resume polling a claim already in flight (§7.1).
    const active = await this.activeWithdrawalId(userObjectId);
    const disabled: SolanaWithdrawConfigView = {
      enabled: false,
      unavailable_reason: 'disabled',
      cluster: null,
      program_id: null,
      usdc_mint: null,
      siws_domain: null,
      siws_uri: null,
      ledger_currency: LEDGER_CURRENCY,
      min_payout_atomic: null,
      max_payout_atomic: null,
      active_withdrawal_id: active,
    };

    const railReason = await this.gate.unavailableReason();
    if (railReason === 'disabled') return disabled;
    const member = await this.memberContext(userId);
    if (!(await this.isMember(member))) return disabled;

    // A member past the membership gates sees the rail's identity (SEC-12).
    const config = this.railStatus.current()?.config ?? null;
    const observation = await this.chain.readWatcherObservation();
    let reason: SolanaUnavailableReason | null = null;
    if (
      railReason === 'paused' ||
      !(await this.marketValveOpen(member)) ||
      observation.paused === true
    ) {
      reason = 'paused';
    } else if (
      railReason === 'maintenance' ||
      !observation.observedAt ||
      this.runtime.now() - observation.observedAt.getTime() >
        WATCHER_OBSERVATION_MAX_AGE_MS ||
      observation.paused === null ||
      // §7.1 table: a stale sender heartbeat (§9.6) is `maintenance`, as the
      // challenge would answer. A Mongo read, not an RPC call.
      !(await this.heartbeat.isSenderFresh(new Date(this.runtime.now())))
    ) {
      reason = 'maintenance';
    }

    const configuredMax = config?.maxPayoutAtomic ?? null;
    const onchainMax = observation.maxPerClaimAtomic;
    const maxPayout =
      configuredMax !== null && onchainMax !== null
        ? configuredMax < onchainMax
          ? configuredMax
          : onchainMax
        : null;
    return {
      enabled: reason === null,
      unavailable_reason: reason,
      cluster: config?.cluster ?? null,
      program_id: config?.programId ?? null,
      usdc_mint: config?.usdcMint ?? null,
      siws_domain: config?.siwsDomain ?? null,
      siws_uri: config?.siwsUri ?? null,
      ledger_currency: LEDGER_CURRENCY,
      min_payout_atomic:
        config?.minPayoutAtomic != null
          ? formatSolanaUint(config.minPayoutAtomic)
          : null,
      max_payout_atomic:
        maxPayout !== null ? formatSolanaUint(maxPayout) : null,
      active_withdrawal_id: active,
    };
  }

  // ---------------------------------------------------------------------------
  // POST /withdraw/solana/challenge
  // ---------------------------------------------------------------------------

  async createChallenge(
    userId: string,
    body: { amount: unknown; currency: unknown; recipient: unknown },
  ): Promise<SolanaChallengeView> {
    const userObjectId = this.userObjectId(userId);
    // Steps 1 and 2: membership first, then brakes, latch, config.
    const gates = await this.evaluateGates(userId);
    if (gates.reason !== null) throw solanaRailUnavailable(gates.reason);
    const { rail, member } = gates;
    const { config } = rail;

    // Step 3: body grammar.
    if (body.currency !== LEDGER_CURRENCY) {
      throw solanaRefusal(
        400,
        'SOLANA_CURRENCY_UNSUPPORTED',
        'USDC withdrawals are offered from a THB balance only.',
      );
    }
    const requestedMinor = parseSolanaThbAmountMinor(body.amount);
    if (requestedMinor === null || requestedMinor <= 0n) {
      throw this.amountOutOfRange('invalid_amount', {
        min: config.minPayoutAtomic!,
        max: config.maxPayoutAtomic!,
      });
    }
    const recipient = body.recipient;
    if (!isStrictBase58(recipient, 32)) {
      throw this.recipientInvalid();
    }

    // Step 4: one active claim per member.
    await this.assertNoActiveSlot(userObjectId);

    // Step 5: program and rail state at `confirmed`, then the sender heartbeat.
    const vaultTokenAccount = await findClassicAta({
      owner: rail.vault as Address,
      mint: rail.usdcMint as Address,
    });
    const recipientTokenAccount = await findClassicAta({
      owner: recipient as Address,
      mint: rail.usdcMint as Address,
    });
    const chainState = await this.chain.readChallengeState({
      cluster: rail.cluster,
      programId: rail.programId,
      usdcMint: rail.usdcMint,
      vault: rail.vault,
      vaultTokenAccount,
      claimAuthority: rail.claimAuthority,
      recipient,
      recipientTokenAccount,
    });
    if (chainState.ok === false && chainState.refusal !== 'recipient_invalid') {
      this.logger.warn(`solana_challenge_refused cause=${chainState.cause}`);
      throw solanaRailUnavailable(chainState.refusal);
    }
    if (!(await this.heartbeat.isSenderFresh(new Date(this.runtime.now())))) {
      this.logger.warn('solana_challenge_refused cause=sender_heartbeat_stale');
      throw solanaRailUnavailable('maintenance');
    }

    // Step 6: recipient rules, in the contract's order.
    if (
      isRefusedSolanaRecipient(recipient, [
        rail.programId,
        rail.vault,
        vaultTokenAccount,
        rail.usdcMint,
        rail.claimAuthority,
        rail.feePayer,
      ]) ||
      (chainState.ok === false &&
        chainState.cause === 'recipient_not_system_owned')
    ) {
      throw this.recipientInvalid();
    }
    const [entry, memberBinding, recipientBinding] = await Promise.all([
      this.readEntry(userObjectId),
      this.readBinding({ user_id: userObjectId }),
      this.readBinding({ recipient }),
    ]);
    const allowlist = evaluateSolanaAllowlist({
      cluster: rail.cluster,
      stage: 'challenge',
      userId: member.userId,
      entry,
      memberBinding,
      recipientBinding,
      recipient,
    });
    if (allowlist.ok === false) throw this.allowlistRefusal(allowlist);
    if (!chainState.ok) throw this.recipientInvalid();
    const okChain = chainState as Extract<
      SolanaChallengeChainState,
      { ok: true }
    >;

    // Step 7: the no-stale FX quote.
    const fx = await quoteThbPerUsdForSolana(
      { fetch: this.runtime.fxFetch, now: () => this.runtime.now() },
      {
        SOLANA_WITHDRAW_FX_SPREAD_BPS: config.fxSpreadBps!,
        SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS: config.fxMaxAgeSeconds!,
        SOLANA_WITHDRAW_FX_MIN_E8: config.fxMinE8!,
        SOLANA_WITHDRAW_FX_MAX_E8: config.fxMaxE8!,
      },
    );
    if (fx.ok === false) {
      this.logger.warn(
        `solana_challenge_quote_unavailable reason=${fx.reason}`,
      );
      throw solanaRefusal(
        503,
        'SOLANA_QUOTE_UNAVAILABLE',
        'The exchange rate is unavailable right now. Try again shortly.',
      );
    }

    // Step 8: amounts, fee and bounds (§6.3 to §6.5).
    const balance = await this.withdrawService.checkWithdraw(member.userId);
    const availableThb = Number(balance?.netAmountTHB ?? 0);
    const [feeRate, sponsorship] = await Promise.all([
      this.feeRates.findOne().exec(),
      this.sponsorships
        .findOne({ user_id: userObjectId }, { _id: 1 })
        .lean()
        .exec(),
    ]);
    const quote = quoteSolanaPayoutAmounts({
      amount: body.amount,
      feeRate,
      availableBalance: availableThb,
      market: member.market,
      countries: member.countries,
      recipientAtaAbsent: !okChain.recipientAtaExists,
      ataSponsorshipUsed: sponsorship !== null,
      thbPerUsdE8: fx.thbPerUsdE8,
      onchainMaxPerClaimAtomic: okChain.maxPerClaimAtomic,
      config: {
        SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC: config.minPayoutAtomic!,
        SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC: config.maxPayoutAtomic!,
        SOLANA_WITHDRAW_FEE_FLOOR_MINOR: config.feeFloorMinor!,
        SOLANA_WITHDRAW_ATA_FEE_MINOR: config.ataFeeMinor!,
      },
    });
    if (quote.ok === false) {
      if (quote.code === 'SOLANA_INSUFFICIENT_BALANCE') {
        throw this.insufficientBalance();
      }
      throw solanaRefusal(
        400,
        'SOLANA_AMOUNT_OUT_OF_RANGE',
        'The amount is outside the range USDC withdrawals allow.',
        {
          reason: quote.reason,
          min_payout_atomic: quote.min_payout_atomic,
          max_payout_atomic: quote.max_payout_atomic,
        },
      );
    }
    // Step 5's "vault token balance at least the payout", which needs the
    // payout this step computes.
    if (okChain.vaultBalanceAtomic < quote.payout_amount_atomic) {
      this.logger.warn('solana_challenge_refused cause=vault_low');
      throw solanaRailUnavailable('maintenance');
    }

    // Step 9: advisory balance preview; the submit re-checks in its lock.
    if (quote.deducted_minor > solanaMinorFromLedgerThb(availableThb)) {
      throw this.insufficientBalance();
    }

    // Step 10: per-member daily limits (§7.6).
    const daily = await this.dailyLimit(
      userObjectId,
      quote.payout_amount_atomic,
      config,
    );
    if (daily.ok === false) throw this.dailyLimitRefusal(daily);

    // Step 11: ids, the exact message bytes, and the challenge record.
    const issuedAtMs = this.runtime.now();
    const ttlSeconds = SIWS_ENVIRONMENT[rail.cluster].ttlSeconds;
    const expirationMs = issuedAtMs + ttlSeconds * 1000;
    const challengeId = new Types.ObjectId();
    const withdrawalId = new Types.ObjectId();
    const payoutIdHex = drawPayoutIdHex();
    const nonce = randomBytes(16).toString('hex');
    let message: Uint8Array;
    try {
      message = renderConsentMessage({
        cluster: rail.cluster,
        recipient,
        amountAtomic: quote.payout_amount_atomic,
        deductedMinor: quote.deducted_minor,
        feeMinor: quote.fee_minor,
        nonce,
        issuedAtMs,
        expirationMs,
        withdrawalId: withdrawalId.toHexString(),
        payoutIdHex,
        programId: rail.programId,
        domain: config.siwsDomain!,
        uri: config.siwsUri!,
      });
    } catch (error) {
      // A render refusal is a config fault (domain, cluster), never input.
      this.logger.error(
        `solana_challenge_render_failed error=${errorName(error)}`,
      );
      throw solanaRailUnavailable('maintenance');
    }

    try {
      await this.challenges.create({
        _id: challengeId,
        user_id: userObjectId,
        withdrawal_id: withdrawalId,
        payout_id: payoutIdHex,
        cluster: rail.cluster,
        genesis_hash: SOLANA_CLUSTER_PINS[rail.cluster].genesisHash,
        program_id: rail.programId,
        usdc_mint: rail.usdcMint,
        vault: rail.vault,
        vault_token_account: vaultTokenAccount,
        recipient,
        recipient_token_account: recipientTokenAccount,
        ata_sponsored: quote.ata_sponsored,
        requested_minor: formatSolanaUint(quote.requested_minor),
        fee_minor: formatSolanaUint(quote.fee_minor),
        fee_policy_minor: formatSolanaUint(quote.fee_policy_minor),
        fee_floor_minor: formatSolanaUint(quote.fee_floor_minor),
        net_minor: formatSolanaUint(quote.net_minor),
        value_minor: formatSolanaUint(quote.value_minor),
        deducted_minor: formatSolanaUint(quote.deducted_minor),
        remainder_minor: formatSolanaUint(quote.remainder_minor),
        payout_amount_atomic: formatSolanaUint(quote.payout_amount_atomic),
        dust_policy: quote.dust_policy,
        fx_source: fx.quote.fx_source,
        fx_raw: fx.quote.fx_raw,
        fx_thb_per_usd_e8: fx.quote.fx_thb_per_usd_e8,
        fx_spread_bps: fx.quote.fx_spread_bps,
        fx_as_of: fx.quote.fx_as_of,
        fx_fetched_at: fx.quote.fx_fetched_at,
        message: Buffer.from(message),
        domain: config.siwsDomain!,
        uri: config.siwsUri!,
        nonce,
        issued_at_ms: issuedAtMs,
        expiration_ms: expirationMs,
        state: 'issued',
        purge_at: new Date(issuedAtMs + CHALLENGE_PURGE_AFTER_MS),
      });
    } catch (error) {
      if (duplicateKeyPattern(error) !== null) {
        // A repeated payout id or nonce means a broken RNG (D-I1, D-I3).
        this.logger.error('solana_challenge_duplicate_random_id');
        throw this.conflict();
      }
      throw error;
    }

    return {
      challenge_id: challengeId.toHexString(),
      withdrawal_id: withdrawalId.toHexString(),
      payout_id: payoutIdHex,
      cluster: rail.cluster,
      program_id: rail.programId,
      usdc_mint: rail.usdcMint,
      recipient,
      recipient_token_account: recipientTokenAccount,
      ata_sponsored: quote.ata_sponsored,
      quote: {
        ledger_currency: LEDGER_CURRENCY,
        requested_minor: formatSolanaUint(quote.requested_minor),
        fee_minor: formatSolanaUint(quote.fee_minor),
        net_minor: formatSolanaUint(quote.net_minor),
        value_minor: formatSolanaUint(quote.value_minor),
        deducted_minor: formatSolanaUint(quote.deducted_minor),
        remainder_minor: formatSolanaUint(quote.remainder_minor),
        dust_policy: quote.dust_policy,
        payout_amount_atomic: formatSolanaUint(quote.payout_amount_atomic),
        fx: {
          source: fx.quote.fx_source,
          raw: fx.quote.fx_raw,
          thb_per_usd_e8: fx.quote.fx_thb_per_usd_e8,
          spread_bps: fx.quote.fx_spread_bps,
          as_of: fx.quote.fx_as_of.toISOString(),
        },
      },
      message: Buffer.from(message).toString('base64'),
      ttl_seconds: ttlSeconds,
      issued_at: iso(issuedAtMs),
      expiration_time: iso(expirationMs),
    };
  }

  // ---------------------------------------------------------------------------
  // POST /withdraw/solana/withdrawals
  // ---------------------------------------------------------------------------

  async submit(
    userId: string,
    idempotencyKey: unknown,
    body: {
      challenge_id: unknown;
      address: unknown;
      signed_message: unknown;
      signature: unknown;
    },
  ): Promise<SolanaSubmitResult> {
    // §4.5: the server clock, read once at the start of the request.
    const nowMs = this.runtime.now();
    const userObjectId = this.userObjectId(userId);

    // Step 1: the replay lookup runs first. A hit runs no gate, signature or
    // clock check.
    if (
      typeof idempotencyKey !== 'string' ||
      !SOLANA_IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
    ) {
      throw this.idempotencyKeyInvalid();
    }
    const effectHash = solanaWithdrawEffectHash({
      challengeId: body.challenge_id,
      address: body.address,
      signature: body.signature,
    });
    const replayed = await this.replayLookup(
      userObjectId,
      idempotencyKey,
      effectHash,
    );
    if (replayed) return this.replayResult(replayed);

    // Steps 2 to 7 run before any gate, even with the rail off (§7.1). A
    // non-member never holds a challenge, so whether the rail is on or off
    // they read the same 400 or 404 here, and the rail's existence stays
    // hidden (SEC-12). A rail that is off still stops every submit: its
    // `disabled` is reported at step 8, before any member read or write.

    // Step 2: body shape.
    const challengeIdHex = body.challenge_id;
    if (
      typeof challengeIdHex !== 'string' ||
      !OBJECT_ID_HEX.test(challengeIdHex)
    ) {
      throw this.invalidId('challenge_id must be 24 lowercase hex characters.');
    }
    if (idempotencyKey !== `solana-${challengeIdHex}`) {
      throw this.idempotencyKeyInvalid();
    }
    if (!isStrictBase58(body.address, 32)) throw this.addressMismatch();
    const signature = decodeStrictBase58(body.signature, 64);
    if (!signature) throw this.signatureInvalid();
    const address = body.address;
    const signatureText = body.signature as string;
    let signedMessage: Uint8Array | null = null;
    if (body.signed_message !== '') {
      signedMessage = decodeStrictBase64(body.signed_message);
      if (!signedMessage) throw this.signedMessageMismatch();
    }

    // Step 3: the challenge, by id AND owner: absent, purged or another
    // member's all read the same.
    const challenge = (await this.challenges
      .findOne({
        _id: new Types.ObjectId(challengeIdHex),
        user_id: userObjectId,
      })
      .lean()
      .exec()) as ChallengeDoc | null;
    if (!challenge) {
      throw solanaRefusal(
        404,
        'SOLANA_CHALLENGE_NOT_FOUND',
        'This withdrawal request was not found. Start a new one.',
      );
    }
    if (challenge.state === 'consumed') throw this.challengeConsumed();

    // Steps 4 to 6: consent, over the stored bytes only.
    if (address !== challenge.recipient) throw this.addressMismatch();
    const stored = storedBytes(challenge.message);
    if (!stored) {
      this.logger.error('solana_challenge_message_unreadable');
      throw this.conflict();
    }
    if (signedMessage && !bytesEqual(signedMessage, stored)) {
      throw this.signedMessageMismatch();
    }
    const recipientKey = decodeStrictBase58(challenge.recipient, 32);
    if (
      !recipientKey ||
      verifyConsentSignature(recipientKey, stored, signature) !== 'ok'
    ) {
      throw this.signatureInvalid();
    }

    // Step 7: the intake window.
    if (
      !isWithinSolanaConsentWindow({
        issuedAtMs: challenge.issued_at_ms,
        expirationMs: challenge.expiration_ms,
        nowMs,
      })
    ) {
      throw this.challengeExpired();
    }

    // Step 8: the gates again, then the deployment the challenge was made for.
    const gates = await this.evaluateGates(userId);
    if (gates.reason !== null) throw solanaRailUnavailable(gates.reason);
    const { rail, member } = gates;
    if (
      challenge.cluster !== rail.cluster ||
      challenge.genesis_hash !==
        SOLANA_CLUSTER_PINS[rail.cluster].genesisHash ||
      challenge.program_id !== rail.programId ||
      challenge.usdc_mint !== rail.usdcMint ||
      challenge.vault !== rail.vault
    ) {
      throw this.challengeExpired();
    }

    // Derived before the transaction: no RPC, no await on the network.
    const receipt = await findReceiptPda({
      programAddress: rail.programId as Address,
      vault: rail.vault as Address,
      payoutId: payoutIdFromHex(challenge.payout_id),
    });

    // Step 9: one serialized transaction under the member's withdraw lock.
    let outcome: Record<string, unknown> | typeof CHALLENGE_CAS_LOST;
    try {
      outcome = await this.withdrawService.runSerializedWithdrawForRail(
        member.userId,
        (session) =>
          this.reserve(session, {
            nowMs,
            member,
            rail,
            challenge,
            idempotencyKey,
            effectHash: effectHash as string,
            signature: signatureText,
            receiptAddress: receipt.address,
          }),
      );
    } catch (error) {
      throw this.mapReserveError(error, challenge.withdrawal_id);
    }

    if (outcome === CHALLENGE_CAS_LOST) {
      // §7.1 step 9.1: repeat the replay lookup once.
      const winner = await this.replayLookup(
        userObjectId,
        idempotencyKey,
        effectHash,
      );
      if (winner) return this.replayResult(winner);
      throw nowMs > challenge.expiration_ms
        ? this.challengeExpired()
        : this.challengeConsumed();
    }

    this.afterCommit(member, outcome);
    return {
      httpStatus: 201,
      body: { ...solanaWithdrawStatusView(outcome), reused: false },
    };
  }

  // ---------------------------------------------------------------------------
  // GET /withdraw/solana/withdrawals/:id
  // ---------------------------------------------------------------------------

  async getWithdrawal(
    userId: string,
    id: unknown,
  ): Promise<SolanaWithdrawStatusView> {
    if (typeof id !== 'string' || !OBJECT_ID_HEX.test(id)) {
      throw this.invalidId(
        'The withdrawal id must be 24 lowercase hex characters.',
      );
    }
    const userObjectId = this.userObjectId(userId);
    // IDOR-safe: another member's row reads exactly like a missing one.
    const row = await this.withdraws
      .findOne({
        _id: new Types.ObjectId(id),
        user_id: userObjectId,
        method: 'solana_usdc',
      })
      .lean()
      .exec();
    if (!row) {
      throw solanaRefusal(
        404,
        'SOLANA_WITHDRAWAL_NOT_FOUND',
        'This USDC withdrawal was not found.',
      );
    }
    return solanaWithdrawStatusView(row as unknown as Record<string, unknown>);
  }

  // ---------------------------------------------------------------------------
  // Step 9: the reservation transaction
  // ---------------------------------------------------------------------------

  private async reserve(
    session: ClientSession,
    input: {
      nowMs: number;
      member: MemberContext;
      rail: RailTarget;
      challenge: ChallengeDoc;
      idempotencyKey: string;
      effectHash: string;
      signature: string;
      receiptAddress: string;
    },
  ): Promise<Record<string, unknown> | typeof CHALLENGE_CAS_LOST> {
    const { nowMs, member, rail, challenge } = input;
    const { userObjectId } = member;
    const { config } = rail;
    const now = new Date(nowMs);
    const withdrawalId = challenge.withdrawal_id;

    // 9.1: burn the challenge, which burns its nonce.
    const burned = await this.challenges
      .findOneAndUpdate(
        {
          _id: challenge._id,
          user_id: userObjectId,
          state: 'issued',
          expiration_ms: { $gte: nowMs },
        },
        {
          $set: {
            state: 'consumed',
            consumed_at: now,
            withdrawal_id: withdrawalId,
          },
        },
        { session, returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (!burned) return CHALLENGE_CAS_LOST;

    // 9.2 and 9.3: the allowlist re-read and the wallet binding, in session
    // (one operation at a time: a session is not used concurrently).
    const entry = await this.readEntry(userObjectId, session);
    const memberBinding = await this.readBinding(
      { user_id: userObjectId },
      session,
    );
    const recipientBinding = await this.readBinding(
      { recipient: challenge.recipient },
      session,
    );
    const allowlist = evaluateSolanaAllowlist({
      cluster: rail.cluster,
      stage: 'submit',
      userId: member.userId,
      entry,
      memberBinding,
      recipientBinding,
      recipient: challenge.recipient,
    });
    if (allowlist.ok === false) throw this.allowlistRefusal(allowlist);
    if (allowlist.bind) {
      try {
        await this.bindings.create(
          [
            {
              recipient: challenge.recipient,
              user_id: userObjectId,
              cluster: rail.cluster,
              source: allowlist.bind,
              bound_at: now,
              first_withdrawal_id: withdrawalId,
            },
          ],
          { session },
        );
      } catch (error) {
        const pattern = duplicateKeyPattern(error);
        if (pattern === 'recipient') throw this.recipientInUse();
        if (pattern === 'user_id') throw this.recipientNotAllowed();
        if (pattern !== null) throw this.conflict();
        throw error;
      }
    }

    // 9.4: the active slot.
    await this.assertNoActiveSlot(userObjectId, session);

    // 9.5: per-member daily count and amount.
    const payoutAtomic = BigInt(challenge.payout_amount_atomic);
    const daily = await this.dailyLimit(
      userObjectId,
      payoutAtomic,
      config,
      session,
    );
    if (daily.ok === false) throw this.dailyLimitRefusal(daily);

    // 9.6: the configured bounds only (no onchain read at submit, D-R20).
    const bounds = checkSolanaPayoutAmountBounds(payoutAtomic, {
      minPayoutAtomic: config.minPayoutAtomic!,
      maxPayoutAtomic: config.maxPayoutAtomic!,
    });
    if (bounds) {
      throw this.amountOutOfRange(bounds, {
        min: config.minPayoutAtomic!,
        max: config.maxPayoutAtomic!,
      });
    }

    // 9.7: the authoritative balance, under the lock.
    const balance = await this.withdrawService.checkWithdraw(member.userId);
    const availableThb = Number(balance?.netAmountTHB ?? 0);
    const deductedMinor = BigInt(challenge.deducted_minor);
    if (deductedMinor > solanaMinorFromLedgerThb(availableThb)) {
      throw this.insufficientBalance();
    }

    // 9.8: the fee from the current FeeRate and sponsorship state.
    const feeRate = await this.feeRates.findOne().session(session).exec();
    const sponsorship = await this.sponsorships
      .findOne({ user_id: userObjectId }, { _id: 1 }, { session })
      .lean()
      .exec();
    // The challenge stores whether the ATA was sponsored, not whether it was
    // absent. A floor above the configured base means the ATA fee was
    // charged, so the ATA was absent; any config change in between reads as
    // a different fee, which is a new quote.
    const recipientAtaAbsent =
      challenge.ata_sponsored ||
      BigInt(challenge.fee_floor_minor) !== config.feeFloorMinor;
    const fee = resolveSolanaFee({
      feeRate,
      requestedMinor: BigInt(challenge.requested_minor),
      availableBalance: availableThb,
      market: member.market,
      countries: member.countries,
      recipientAtaAbsent,
      ataSponsorshipUsed: sponsorship !== null,
      config: {
        SOLANA_WITHDRAW_FEE_FLOOR_MINOR: config.feeFloorMinor!,
        SOLANA_WITHDRAW_ATA_FEE_MINOR: config.ataFeeMinor!,
      },
    });
    if (fee.ok === false) {
      if (fee.code === 'SOLANA_INSUFFICIENT_BALANCE') {
        throw this.insufficientBalance();
      }
      throw this.quoteChanged();
    }
    if (
      fee.fee_minor !== BigInt(challenge.fee_minor) ||
      fee.ata_sponsored !== challenge.ata_sponsored
    ) {
      throw this.quoteChanged();
    }

    // 9.9: the one sponsored ATA.
    if (challenge.ata_sponsored) {
      try {
        await this.sponsorships.create(
          [
            {
              user_id: userObjectId,
              recipient: challenge.recipient,
              recipient_token_account: challenge.recipient_token_account,
              withdrawal_id: withdrawalId,
              created_at: now,
            },
          ],
          { session },
        );
      } catch (error) {
        if (duplicateKeyPattern(error) !== null) throw this.quoteChanged();
        throw error;
      }
    }

    // 9.10: the row (§6.7), through the model.
    const feeMinor = BigInt(challenge.fee_minor);
    const row = {
      _id: withdrawalId,
      user_id: userObjectId,
      ...(member.market ? { market: member.market } : {}),
      status: 'pending',
      method: 'solana_usdc',
      withdraw_mode: 'solana_claim',
      currency: LEDGER_CURRENCY,
      amount_total: Number(deductedMinor) / 100,
      amount_net: Number(deductedMinor - feeMinor) / 100,
      percent_fee: 0,
      withdraw_fee_base: Number(feeMinor) / 100,
      withdraw_fee_final: Number(feeMinor) / 100,
      withdraw_fee_discount: 0,
      mycashback_id: [],
      conversion_id: [],
      address: '',
      tx_hash: '',
      tx_hash_record: '',
      account_number: '',
      bank_name: '',
      account_name: member.accountName,
      rate: 0,
      idempotency_key: input.idempotencyKey,
      idempotency_effect_hash: input.effectHash,
      solana_cluster: rail.cluster,
      solana_genesis_hash: challenge.genesis_hash,
      solana_program_id: challenge.program_id,
      solana_mint: challenge.usdc_mint,
      solana_vault: challenge.vault,
      solana_vault_token_account: challenge.vault_token_account,
      solana_recipient: challenge.recipient,
      solana_recipient_token_account: challenge.recipient_token_account,
      solana_receipt_address: input.receiptAddress,
      solana_payout_id: challenge.payout_id,
      solana_amount_atomic: challenge.payout_amount_atomic,
      solana_requested_minor: challenge.requested_minor,
      solana_fee_minor: challenge.fee_minor,
      solana_fee_policy_minor: challenge.fee_policy_minor,
      solana_fee_floor_minor: challenge.fee_floor_minor,
      solana_net_minor: challenge.net_minor,
      solana_value_minor: challenge.value_minor,
      solana_deducted_minor: challenge.deducted_minor,
      solana_remainder_minor: challenge.remainder_minor,
      solana_dust_policy: challenge.dust_policy,
      solana_fx_source: challenge.fx_source,
      solana_fx_raw: challenge.fx_raw,
      solana_fx_thb_per_usd_e8: challenge.fx_thb_per_usd_e8,
      solana_fx_spread_bps: challenge.fx_spread_bps,
      solana_fx_as_of: challenge.fx_as_of,
      solana_fx_fetched_at: challenge.fx_fetched_at,
      solana_challenge_id: challenge._id.toHexString(),
      solana_consent_message: Buffer.from(storedBytes(challenge.message)!),
      solana_consent_signature: input.signature,
      solana_consent_nonce: challenge.nonce,
      solana_consent_domain: challenge.domain,
      solana_consent_uri: challenge.uri,
      solana_consent_issued_at_ms: challenge.issued_at_ms,
      solana_consent_expiration_ms: challenge.expiration_ms,
      solana_consented_at: now,
      solana_ata_sponsored: challenge.ata_sponsored,
      solana_claim_state: 'reserved',
      solana_slot_active: true,
      solana_next_attempt_at: now,
    };
    let created;
    try {
      [created] = await this.withdraws.create([row as unknown as Withdraw], {
        session,
      });
    } catch (error) {
      const pattern = duplicateKeyPattern(error);
      if (pattern === 'solana_slot_active,user_id')
        throw this.activeClaim(null);
      if (pattern !== null) throw this.conflict();
      throw error;
    }

    // 9.11: the audit row, in the same transaction. No address, signature
    // or consent bytes: the row is the evidence.
    const withdrawalHex = withdrawalId.toHexString();
    await this.adminActivity.appendRequired(
      {
        actor_type: 'customer',
        actor_id: member.userId,
        action: SOLANA_REQUESTED_ACTION,
        entity_type: 'withdraw',
        entity_id: withdrawalHex,
        summary: `Member ${member.userId.slice(-6)} requested a USDC withdrawal on Solana ${rail.cluster}.`,
        metadata: {
          cluster: rail.cluster,
          challenge_id: challenge._id.toHexString(),
          amount_atomic: challenge.payout_amount_atomic,
          deducted_minor: challenge.deducted_minor,
          fee_minor: challenge.fee_minor,
          ata_sponsored: challenge.ata_sponsored,
        },
        occurred_at: now,
      },
      session,
    );
    return created.toObject() as unknown as Record<string, unknown>;
  }

  /** §7.1 step 10: post-commit only, and never fails the request. */
  private afterCommit(member: MemberContext, row: Record<string, unknown>) {
    const withdrawalId = String(row._id);
    const amountNet = Number(row.amount_net);
    try {
      this.telemetry.captureWithdrawRequested({
        userId: member.userId,
        withdrawMethod: 'solana_usdc',
        amount: amountNet,
        currency: LEDGER_CURRENCY,
        withdrawalId,
      });
      this.telemetry.alertOpsWithdrawRequested({
        userId: member.userId,
        withdrawMethod: 'solana_usdc',
        amount: amountNet,
        currency: LEDGER_CURRENCY,
        withdrawalId,
      });
      void this.telemetry.notifyWithdrawTransition('withdrawal.requested', {
        _id: row._id,
        user_id: row.user_id,
        amount_net: amountNet,
        currency: LEDGER_CURRENCY,
        method: 'solana_usdc',
      });
      this.senderKick.kick(withdrawalId);
    } catch (error) {
      this.logger.error(
        `solana_submit_post_commit_failed error=${errorName(error)}`,
      );
    }
  }

  private mapReserveError(
    error: unknown,
    withdrawalId: Types.ObjectId,
  ): unknown {
    if (
      error instanceof WithdrawBlockedError &&
      error.blockCause === 'wallet_frozen'
    ) {
      return solanaRefusal(
        403,
        'SOLANA_WALLET_FROZEN',
        'Your wallet is frozen. Contact support before withdrawing.',
      );
    }
    // After the frozen check: WithdrawBlockedError is an HttpException too.
    if (error instanceof HttpException) return error;
    if (hasErrorLabel(error, 'UnknownTransactionCommitResult')) {
      // §7.2: the commit may have happened. Poll the pre-allocated id; on 404
      // repeat the submit with the same key, which the replay lookup makes safe.
      return solanaRefusal(
        503,
        'SOLANA_OUTCOME_UNKNOWN',
        'We could not confirm the result yet. Check the withdrawal status.',
        { withdrawal_id: withdrawalId.toHexString() },
      );
    }
    if (duplicateKeyPattern(error) !== null) return this.conflict();
    this.logger.error(`solana_submit_failed error=${errorName(error)}`);
    return error;
  }

  // ---------------------------------------------------------------------------
  // Gates (§7.1 steps 1 and 2; submit step 8)
  // ---------------------------------------------------------------------------

  /**
   * Membership (allowlist, THB market, crypto rail, attestation) reports
   * `disabled` before any rail state is observable (SEC-12); then the brakes,
   * market valve and latch (`paused`); then config completeness
   * (`maintenance`). The same precedence as `GET config`. A rail that is off
   * answers before any member read, so it does no work for a member.
   */
  private async evaluateGates(userId: string): Promise<GateOutcome> {
    const railReason = await this.gate.unavailableReason();
    if (railReason === 'disabled') {
      return { reason: 'disabled', rail: null, member: null };
    }
    const member = await this.memberContext(userId);
    if (!(await this.isMember(member))) {
      return { reason: 'disabled', rail: null, member };
    }
    if (railReason === 'paused' || !(await this.marketValveOpen(member))) {
      return { reason: 'paused', rail: null, member };
    }
    const rail = this.railTarget();
    if (railReason === 'maintenance' || !rail) {
      return { reason: 'maintenance', rail: null, member };
    }
    return { reason: null, rail, member };
  }

  private async isMember(member: MemberContext): Promise<boolean> {
    const entry = await this.readEntry(member.userObjectId);
    if (!entry) return false;
    const cluster = this.railStatus.current()?.config.cluster ?? null;
    // Without a cluster the mode is unknown; the entry alone admits, and the
    // incomplete config then reads as `maintenance`.
    if (cluster) {
      const verdict = evaluateSolanaAllowlist({
        cluster,
        stage: 'config',
        userId: member.userId,
        entry,
        memberBinding: null,
        recipientBinding: null,
        recipient: null,
      });
      if (!verdict.ok) return false;
    }
    const iso2 = parseIso2(member.market) ?? DEFAULT_WITHDRAW_MARKET;
    const country = countryByIso2(iso2, member.countries);
    if (country?.fee_lane !== LEDGER_CURRENCY) return false;
    return isPayoutRailAllowedForMarket(
      member.market,
      'crypto',
      member.countries,
    );
  }

  private async marketValveOpen(member: MemberContext): Promise<boolean> {
    return isWithdrawalRequestsEnabledForMarket(
      member.market,
      await this.marketAvailability.getAvailability(),
      this.env,
    );
  }

  private railTarget(): RailTarget | null {
    const config = this.railStatus.current()?.config;
    if (!config) return null;
    const {
      cluster,
      programId,
      usdcMint,
      vault,
      claimAuthority,
      feePayer,
      siwsDomain,
      siwsUri,
      minPayoutAtomic,
      maxPayoutAtomic,
      feeFloorMinor,
      ataFeeMinor,
      fxSpreadBps,
      fxMaxAgeSeconds,
      fxMinE8,
      fxMaxE8,
      maxClaimsPerDay,
      maxAtomicPerDay,
    } = config;
    if (
      !cluster ||
      !programId ||
      !usdcMint ||
      !vault ||
      !claimAuthority ||
      !feePayer ||
      !siwsDomain ||
      !siwsUri ||
      minPayoutAtomic === null ||
      maxPayoutAtomic === null ||
      feeFloorMinor === null ||
      ataFeeMinor === null ||
      fxSpreadBps === null ||
      fxMaxAgeSeconds === null ||
      fxMinE8 === null ||
      fxMaxE8 === null ||
      maxClaimsPerDay === null ||
      maxAtomicPerDay === null
    ) {
      return null;
    }
    return {
      config,
      cluster,
      programId,
      usdcMint,
      vault,
      claimAuthority,
      feePayer,
    };
  }

  private async memberContext(userId: string): Promise<MemberContext> {
    const userObjectId = this.userObjectId(userId);
    const [user, countries] = await Promise.all([
      this.users
        .findById(userObjectId, { market: 1, username: 1 })
        .lean()
        .exec(),
      this.countriesService.list(),
    ]);
    if (!user) throw new UnauthorizedException({ message: 'User not found' });
    const rawMarket = (user as { market?: unknown }).market;
    const username = (user as { username?: unknown }).username;
    return {
      userId: userObjectId.toHexString(),
      userObjectId,
      // As every other lane denormalises it; absent stays absent (#1890).
      market:
        typeof rawMarket === 'string' && rawMarket.trim()
          ? toMarket(rawMarket)
          : undefined,
      accountName: typeof username === 'string' ? username : '',
      countries: countries.countries as readonly CountryRecord[],
    };
  }

  // ---------------------------------------------------------------------------
  // Reads and replays
  // ---------------------------------------------------------------------------

  private async replayLookup(
    userObjectId: Types.ObjectId,
    idempotencyKey: string,
    effectHash: string | null,
  ): Promise<Record<string, unknown> | null> {
    const row = (await this.withdraws
      .findOne({ user_id: userObjectId, idempotency_key: idempotencyKey })
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
    if (!row) return null;
    const decision = decideSolanaCommandReplay({
      storedMethod: row.method,
      storedEffectHash: row.idempotency_effect_hash as string | undefined,
      incomingEffectHash: effectHash,
      storedStatus: row.status,
    });
    if (decision.kind === 'conflict') {
      throw solanaRefusal(409, decision.code, decision.message);
    }
    return row;
  }

  private replayResult(row: Record<string, unknown>): SolanaSubmitResult {
    return {
      httpStatus: 200,
      body: { ...solanaWithdrawStatusView(row), reused: true },
    };
  }

  private async activeWithdrawalId(
    userObjectId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<string | null> {
    const active = await this.withdraws
      .findOne(
        {
          user_id: userObjectId,
          method: 'solana_usdc',
          solana_slot_active: true,
        },
        { _id: 1 },
        { session },
      )
      .lean()
      .exec();
    return active ? String(active._id) : null;
  }

  private async assertNoActiveSlot(
    userObjectId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    const active = await this.activeWithdrawalId(userObjectId, session);
    if (active) throw this.activeClaim(active);
  }

  private async dailyLimit(
    userObjectId: Types.ObjectId,
    payoutAtomic: bigint,
    config: SolanaRailConfig,
    session?: ClientSession,
  ): Promise<SolanaDailyLimitResult> {
    const rows = await this.withdraws
      .find(
        buildSolanaDailyLimitFilter(userObjectId, new Date(this.runtime.now())),
        SOLANA_DAILY_LIMIT_PROJECTION,
        { session },
      )
      .lean()
      .exec();
    return evaluateSolanaDailyLimit({
      rows,
      payoutAtomic,
      maxClaimsPerDay: config.maxClaimsPerDay!,
      maxAtomicPerDay: config.maxAtomicPerDay!,
    });
  }

  private async readEntry(
    userObjectId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<SolanaAllowlistEntryView | null> {
    const entry = await this.allowlist
      .findOne({ user_id: userObjectId }, { wallet: 1 }, { session })
      .lean()
      .exec();
    return entry ? { wallet: entry.wallet } : null;
  }

  private async readBinding(
    filter: { user_id: Types.ObjectId } | { recipient: string },
    session?: ClientSession,
  ): Promise<SolanaWalletBindingView | null> {
    const binding = await this.bindings
      .findOne(filter, { user_id: 1, recipient: 1 }, { session })
      .lean()
      .exec();
    return binding
      ? { user_id: String(binding.user_id), recipient: binding.recipient }
      : null;
  }

  private userObjectId(userId: string): Types.ObjectId {
    if (typeof userId !== 'string' || !OBJECT_ID_HEX.test(userId)) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    return new Types.ObjectId(userId);
  }

  // ---------------------------------------------------------------------------
  // Refusals (§7.2)
  // ---------------------------------------------------------------------------

  private allowlistRefusal(result: {
    ok: false;
    code?: string;
    unavailable_reason?: string;
  }): HttpException {
    if (result.code === 'SOLANA_RECIPIENT_IN_USE') return this.recipientInUse();
    if (result.code === 'SOLANA_RECIPIENT_NOT_ALLOWED') {
      return this.recipientNotAllowed();
    }
    return solanaRailUnavailable('disabled');
  }

  private amountOutOfRange(
    reason: string,
    bounds: { min: bigint; max: bigint },
  ): HttpException {
    return solanaRefusal(
      400,
      'SOLANA_AMOUNT_OUT_OF_RANGE',
      'The amount is outside the range USDC withdrawals allow.',
      {
        reason,
        min_payout_atomic: formatSolanaUint(bounds.min),
        max_payout_atomic: formatSolanaUint(bounds.max),
      },
    );
  }

  private dailyLimitRefusal(result: { cause: string }): HttpException {
    this.logger.log(`solana_daily_limit cause=${result.cause}`);
    return solanaRefusal(
      409,
      'SOLANA_DAILY_LIMIT',
      'You have reached today’s USDC withdrawal limit. Try again tomorrow.',
    );
  }

  private activeClaim(activeWithdrawalId: string | null): HttpException {
    return solanaRefusal(
      409,
      'SOLANA_ACTIVE_CLAIM',
      'A USDC withdrawal is already in progress.',
      activeWithdrawalId ? { active_withdrawal_id: activeWithdrawalId } : {},
    );
  }

  private recipientInvalid(): HttpException {
    return solanaRefusal(
      400,
      'SOLANA_RECIPIENT_INVALID',
      'This wallet cannot receive USDC withdrawals. Choose another wallet.',
    );
  }

  private recipientInUse(): HttpException {
    return solanaRefusal(
      409,
      'SOLANA_RECIPIENT_IN_USE',
      'This wallet is linked to another account.',
    );
  }

  private recipientNotAllowed(): HttpException {
    return solanaRefusal(
      409,
      'SOLANA_RECIPIENT_NOT_ALLOWED',
      'Your account can withdraw only to its linked wallet.',
    );
  }

  private insufficientBalance(): HttpException {
    return solanaRefusal(
      400,
      'SOLANA_INSUFFICIENT_BALANCE',
      'Your cashback balance is too low for this withdrawal.',
    );
  }

  private quoteChanged(): HttpException {
    return solanaRefusal(
      409,
      'SOLANA_QUOTE_CHANGED',
      'The fee changed. Start a new withdrawal.',
    );
  }

  private conflict(): HttpException {
    return solanaRefusal(
      409,
      'SOLANA_CONFLICT',
      'The request conflicted with another change. Retry once.',
    );
  }

  private idempotencyKeyInvalid(): HttpException {
    return solanaRefusal(
      400,
      'SOLANA_IDEMPOTENCY_KEY_INVALID',
      'The Idempotency-Key header must be solana-<challenge_id>.',
    );
  }

  private invalidId(message: string): HttpException {
    return solanaRefusal(400, 'SOLANA_INVALID_ID', message);
  }

  private addressMismatch(): HttpException {
    return solanaRefusal(
      400,
      'SOLANA_ADDRESS_MISMATCH',
      'The signing wallet does not match this withdrawal.',
      { reason: 'consent_address_mismatch' },
    );
  }

  private signedMessageMismatch(): HttpException {
    return solanaRefusal(
      400,
      'SOLANA_SIGNED_MESSAGE_MISMATCH',
      'The signed message does not match this withdrawal.',
      { reason: 'consent_message_mismatch' },
    );
  }

  private signatureInvalid(): HttpException {
    return solanaRefusal(
      400,
      'SOLANA_SIGNATURE_INVALID',
      'The wallet signature is not valid for this withdrawal.',
      { reason: 'consent_signature_invalid' },
    );
  }

  private challengeConsumed(): HttpException {
    return solanaRefusal(
      409,
      'SOLANA_CHALLENGE_CONSUMED',
      'This withdrawal request was already used.',
      { reason: 'consent_already_used' },
    );
  }

  private challengeExpired(): HttpException {
    return solanaRefusal(
      410,
      'SOLANA_CHALLENGE_EXPIRED',
      'This withdrawal request expired. Start a new one.',
      { reason: 'consent_expired' },
    );
  }
}
