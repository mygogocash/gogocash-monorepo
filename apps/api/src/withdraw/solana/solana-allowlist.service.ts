import type { SolanaWithdrawErrorCode } from '@gogocash/contracts';
import {
  HttpException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import { Withdraw } from '../schemas/withdraw.schema';
import { WithdrawBlockedError } from '../withdraw-analytics';
import { WithdrawService } from '../withdraw.service';
import {
  solanaAllowlistMode,
  type SolanaAllowlistCluster,
} from './solana-allowlist-mode';
import { isAllowlistWalletAcceptable } from './solana-recipient-rules';
import { SolanaAllowlistEntry } from './schemas/solana-allowlist.schema';
import { SolanaWalletBinding } from './schemas/solana-wallet-binding.schema';

/** Audit actions of contract v0 §7.3. */
export const SOLANA_ALLOWLIST_ADDED_ACTION = 'withdraw.solana_allowlist_added';
export const SOLANA_ALLOWLIST_REMOVED_ACTION =
  'withdraw.solana_allowlist_removed';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/;
const REASON_MIN_CHARS = 10;
const REASON_MAX_CHARS = 500;

export interface SolanaAdminActor {
  readonly id: string;
  readonly label: string;
}

/** The stored entry as the admin API returns it (§7.3: `201` body). */
export interface SolanaAllowlistEntryResponse {
  readonly user_id: string;
  /** The pinned wallet on mainnet; `null` on devnet (user-only). */
  readonly wallet: string | null;
  readonly added_by: string;
  readonly added_at: string;
  readonly reason: string;
}

function refusal(
  status: number,
  code: SolanaWithdrawErrorCode,
  message: string,
  extra: Readonly<Record<string, unknown>> = {},
): HttpException {
  return new HttpException(
    { statusCode: status, code, message, ...extra },
    status,
  );
}

/** §7: a path or body id that is not 24 lowercase hex, before any query. */
function parseUserId(value: unknown): Types.ObjectId {
  if (typeof value !== 'string' || !OBJECT_ID_HEX.test(value)) {
    throw refusal(
      400,
      'SOLANA_INVALID_ID',
      'user_id must be a 24-character lowercase hex id.',
    );
  }
  return new Types.ObjectId(value);
}

/**
 * §7.3: every mutating body carries a `reason` of 10 to 500 characters
 * (shared with the row and rail actions, #2991).
 */
export function parseSolanaAdminReason(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  const chars = [...reason].length;
  if (chars < REASON_MIN_CHARS || chars > REASON_MAX_CHARS) {
    throw refusal(
      400,
      'SOLANA_ADMIN_REASON_INVALID',
      `reason must be ${REASON_MIN_CHARS} to ${REASON_MAX_CHARS} characters.`,
    );
  }
  return reason;
}

function toResponse(entry: {
  user_id: Types.ObjectId;
  wallet?: string | null;
  added_by: string;
  added_at: Date;
  reason: string;
}): SolanaAllowlistEntryResponse {
  return {
    user_id: entry.user_id.toHexString(),
    wallet: typeof entry.wallet === 'string' ? entry.wallet : null,
    added_by: entry.added_by,
    added_at: entry.added_at.toISOString(),
    reason: entry.reason,
  };
}

/**
 * E11000 is mapped by its key pattern, never by message text, and its
 * `keyValue` is never read or logged (contract v0 §6.8).
 */
function isAllowlistUserIdDuplicate(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, keyPattern } = error as {
    code?: unknown;
    keyPattern?: unknown;
  };
  if (code !== 11000 || !keyPattern || typeof keyPattern !== 'object') {
    return false;
  }
  const keys = Object.keys(keyPattern);
  return keys.length === 1 && keys[0] === 'user_id';
}

function isDuplicateKey(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * #3123 — the Solana pilot allowlist (contract v0 §6.8, §7.3, §7.6, D-L9,
 * D-A5) over the A2 collections.
 *
 * Every write runs inside `runSerializedWithdrawForRail(user_id, ...)`: the
 * member's withdraw lock, the frozen-wallet refusal and one Mongo transaction
 * that also holds the `appendRequired` audit row, so a failed audit write
 * aborts the change and a removal can never interleave with that member's
 * submit. The cluster is an input: it alone decides the mode (§7.6). The ops
 * alert goes out only after the change committed.
 */
@Injectable()
export class SolanaAllowlistService {
  private readonly logger = new Logger(SolanaAllowlistService.name);

  constructor(
    @InjectModel(SolanaAllowlistEntry.name)
    private readonly entries: Model<SolanaAllowlistEntry>,
    @InjectModel(SolanaWalletBinding.name)
    private readonly bindings: Model<SolanaWalletBinding>,
    @InjectModel(Withdraw.name)
    private readonly withdraws: Model<Withdraw>,
    private readonly withdrawService: WithdrawService,
    private readonly adminActivity: AdminActivityService,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  /** The member's entry, or null. Pass the session to read inside a transaction. */
  async findEntry(
    userId: string,
    session?: ClientSession,
  ): Promise<SolanaAllowlistEntryResponse | null> {
    const entry = await this.entries
      .findOne({ user_id: parseUserId(userId) }, null, { session })
      .lean();
    return entry ? toResponse(entry) : null;
  }

  async addEntry(input: {
    readonly cluster: SolanaAllowlistCluster | null;
    readonly railAddresses: readonly string[];
    readonly userId: unknown;
    readonly wallet: unknown;
    readonly reason: unknown;
    readonly actor: SolanaAdminActor;
  }): Promise<SolanaAllowlistEntryResponse> {
    const { cluster, actor } = input;
    const userObjectId = parseUserId(input.userId);
    const reason = parseSolanaAdminReason(input.reason);
    if (cluster === null) {
      // Without a cluster there is no mode, so no wallet rule to apply.
      throw refusal(
        503,
        'SOLANA_RAIL_UNAVAILABLE',
        'SOLANA_CLUSTER is not configured, so the allowlist mode is unknown.',
        { unavailable_reason: 'maintenance' },
      );
    }
    if (
      !isAllowlistWalletAcceptable(cluster, input.wallet, input.railAddresses)
    ) {
      throw refusal(
        400,
        'SOLANA_ALLOWLIST_WALLET_INVALID',
        cluster === 'mainnet'
          ? 'On mainnet the entry pins one wallet: a strict base58 address that is not a program or a rail account.'
          : 'On devnet the entry has no wallet: the member binds one at their first verified withdrawal.',
      );
    }

    const entry = {
      user_id: userObjectId,
      ...(solanaAllowlistMode(cluster) === 'pinned'
        ? { wallet: input.wallet as string }
        : {}),
      added_by: actor.id,
      added_at: new Date(),
      reason,
    };
    const userHex = userObjectId.toHexString();
    await this.serialized(userHex, async (session) => {
      const existing = await this.entries
        .findOne({ user_id: userObjectId }, { _id: 1 }, { session })
        .lean();
      if (existing) throw this.entryExists();
      if (entry.wallet !== undefined) {
        await this.assertPinnableWallet(userObjectId, entry.wallet, session);
      }
      try {
        await this.entries.create([entry], { session });
      } catch (error) {
        if (isAllowlistUserIdDuplicate(error)) throw this.entryExists();
        throw error;
      }
      await this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: SOLANA_ALLOWLIST_ADDED_ACTION,
          entity_type: 'solana_allowlist',
          entity_id: userHex,
          summary: `Added member ${userHex.slice(-6)} to the Solana USDC allowlist (${cluster}).`,
          metadata: { cluster, reason, wallet: entry.wallet ?? null },
          occurred_at: entry.added_at,
        },
        session,
      );
    });

    this.alertChange('added', cluster, userHex, actor, entry.added_at);
    return toResponse(entry);
  }

  /**
   * Removes the entry and the member's wallet binding (§7.3, §7.6). A frozen
   * member is refused with `403 SOLANA_WALLET_FROZEN`: the contract runs the
   * removal inside `runSerializedWithdrawForRail`, a thin wrapper over the
   * frozen-wallet refusal. While frozen the member can neither submit nor be
   * paid (T6 `account_blocked`), so the entry can wait; to remove it anyway,
   * pause the rail, unfreeze, remove, then re-freeze.
   */
  async removeEntry(input: {
    readonly cluster: SolanaAllowlistCluster | null;
    readonly userId: unknown;
    readonly reason: unknown;
    readonly actor: SolanaAdminActor;
  }): Promise<void> {
    const { cluster, actor } = input;
    const userObjectId = parseUserId(input.userId);
    const reason = parseSolanaAdminReason(input.reason);
    // A member with no entry never takes the withdraw lock.
    const present = await this.entries
      .findOne({ user_id: userObjectId }, { _id: 1 })
      .lean();
    if (!present) throw this.entryNotFound();

    const userHex = userObjectId.toHexString();
    const removedAt = new Date();
    await this.serialized(userHex, async (session) => {
      const entry = await this.entries
        .findOne({ user_id: userObjectId }, null, { session })
        .lean();
      if (!entry) throw this.entryNotFound();
      // §7.3, §7.6: never while a claim holds the member's active slot. To stop
      // an in-flight payout an admin freezes the member or pauses the rail.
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
        .lean();
      if (active) {
        throw refusal(
          409,
          'SOLANA_ACTIVE_CLAIM',
          'The member has a USDC withdrawal in progress. Remove them after it ends.',
          { active_withdrawal_id: String(active._id) },
        );
      }
      await this.entries.deleteOne({ user_id: userObjectId }, { session });
      const binding = await this.bindings
        .findOneAndDelete({ user_id: userObjectId }, { session })
        .lean();
      await this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: SOLANA_ALLOWLIST_REMOVED_ACTION,
          entity_type: 'solana_allowlist',
          entity_id: userHex,
          summary: `Removed member ${userHex.slice(-6)} from the Solana USDC allowlist${
            binding ? ' and unbound their wallet' : ''
          }.`,
          metadata: {
            cluster,
            reason,
            wallet: typeof entry.wallet === 'string' ? entry.wallet : null,
            bound_wallet: binding ? binding.recipient : null,
          },
          occurred_at: removedAt,
        },
        session,
      );
    });

    this.alertChange('removed', cluster, userHex, actor, removedAt);
  }

  /**
   * `runSerializedWithdrawForRail` with its two non-coded refusals turned into
   * rail codes: a frozen member (`403 SOLANA_WALLET_FROZEN`, §7.2) and an id
   * with no member account behind it, whose 401 would otherwise read to the
   * admin console as an expired admin session.
   */
  private async serialized(
    userHex: string,
    work: (session: ClientSession) => Promise<void>,
  ): Promise<void> {
    try {
      await this.withdrawService.runSerializedWithdrawForRail(userHex, work);
    } catch (error) {
      if (
        error instanceof WithdrawBlockedError &&
        error.blockCause === 'wallet_frozen'
      ) {
        throw refusal(
          403,
          'SOLANA_WALLET_FROZEN',
          'The member’s wallet is frozen. Unfreeze it before changing their USDC access.',
        );
      }
      if (error instanceof UnauthorizedException) {
        throw refusal(
          400,
          'SOLANA_INVALID_ID',
          'No member account has this user_id.',
        );
      }
      if (isDuplicateKey(error)) {
        throw refusal(
          409,
          'SOLANA_CONFLICT',
          'The change conflicted with another write. Retry once.',
        );
      }
      throw error;
    }
  }

  /**
   * §7.3 refuses a pinned wallet that the §7.1 step 6 recipient rules refuse.
   * These are the rules a local read decides, inside the add transaction: the
   * wallet is bound to another member (the challenge would answer
   * `SOLANA_RECIPIENT_IN_USE`), this member is already bound to a different
   * wallet (`SOLANA_RECIPIENT_NOT_ALLOWED`), or another entry already pins it
   * (whichever member binds first would lock the other out). Without this the
   * add succeeds, audits and alerts, yet the member can never withdraw.
   * Sequential reads (one session, one transaction) under the default binary
   * collation: exact, case-sensitive matches only (§5.5).
   */
  private async assertPinnableWallet(
    userObjectId: Types.ObjectId,
    wallet: string,
    session: ClientSession,
  ): Promise<void> {
    const walletBinding = await this.bindings
      .findOne({ recipient: wallet }, { _id: 0, user_id: 1 }, { session })
      .lean();
    if (walletBinding && !walletBinding.user_id.equals(userObjectId)) {
      throw this.walletInvalid(
        'The wallet is already bound to another member.',
      );
    }
    const memberBinding = await this.bindings
      .findOne({ user_id: userObjectId }, { _id: 0, recipient: 1 }, { session })
      .lean();
    if (memberBinding && memberBinding.recipient !== wallet) {
      throw this.walletInvalid(
        'The member is already bound to a different wallet.',
      );
    }
    const otherPin = await this.entries
      .findOne(
        { wallet, user_id: { $ne: userObjectId } },
        { _id: 1 },
        { session },
      )
      .lean();
    if (otherPin) {
      throw this.walletInvalid(
        'Another allowlist entry already pins this wallet.',
      );
    }
  }

  private walletInvalid(message: string): HttpException {
    return refusal(400, 'SOLANA_ALLOWLIST_WALLET_INVALID', message);
  }

  private entryExists(): HttpException {
    return refusal(
      409,
      'SOLANA_ALLOWLIST_ENTRY_EXISTS',
      'The member is already on the USDC allowlist.',
    );
  }

  private entryNotFound(): HttpException {
    return refusal(
      404,
      'SOLANA_ALLOWLIST_ENTRY_NOT_FOUND',
      'The member is not on the USDC allowlist.',
    );
  }

  /** Post-commit only, and never fails the request that already committed. */
  private alertChange(
    change: 'added' | 'removed',
    cluster: SolanaAllowlistCluster | null,
    userHex: string,
    actor: SolanaAdminActor,
    at: Date,
  ): void {
    this.opsAlerts
      .dispatch({
        event: 'ops.solana.allowlist_changed',
        occurrenceId: `${change}:${userHex}:${at.toISOString()}`,
        vars: {
          allowlistChange: change,
          ...(cluster ? { cluster } : {}),
          userRef: userHex.slice(-6),
          actorRef: actor.id.slice(-6),
          occurredAt: at.toISOString(),
        },
      })
      .catch(() => {
        this.logger.error(
          'Ops alert for a Solana allowlist change could not be dispatched.',
        );
      });
  }
}
