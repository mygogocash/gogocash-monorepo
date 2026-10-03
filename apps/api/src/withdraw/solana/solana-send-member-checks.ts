import {
  isMarketWithdrawalEnabled,
  isPayoutRailAllowedForMarket,
  parseIso2,
} from '@gogocash/contracts';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { CountriesService } from 'src/countries/countries.service';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { User } from 'src/user/schemas/user.schema';

import { SolanaAllowlistEntry } from './schemas/solana-allowlist.schema';
import { SolanaWalletBinding } from './schemas/solana-wallet-binding.schema';
import {
  evaluateSolanaAllowlist,
  type SolanaAllowlistCluster,
} from './solana-allowlist-mode';

/**
 * The member half of the sender's send-time re-checks (contract v0 §9.1 step
 * 2), in contract order:
 *
 * 1. the member is not `wallet_frozen` or `disabled` (T6 `account_blocked`);
 * 2. the allowlist still holds the member, and on mainnet the pinned wallet
 *    equals the row's recipient (T6 `allowlist_removed`), via the #3123
 *    evaluator at its `send` stage;
 * 3. the market valve and the `crypto` payout rail still pass for the
 *    member's market (a T3 hold).
 *
 * The market valve here is the per-market brake only. The global
 * `WITHDRAWAL_REQUESTS_ENABLED` switch stops intake, not the sender (§7.5).
 * Reads may throw: the sender treats a throw as an unknown answer and holds.
 */
export type SolanaSendMemberVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly kind: 'review';
      readonly reviewReason: 'account_blocked' | 'allowlist_removed';
    }
  | {
      readonly ok: false;
      readonly kind: 'hold';
      readonly holdReason: 'settlements_paused';
    };

export interface SolanaSendMemberChecks {
  check(input: {
    readonly userId: Types.ObjectId;
    readonly cluster: SolanaAllowlistCluster;
    readonly recipient: string;
  }): Promise<SolanaSendMemberVerdict>;
}

export const SOLANA_SEND_MEMBER_CHECKS = 'SOLANA_SEND_MEMBER_CHECKS';

@Injectable()
export class SolanaSendMemberChecksService implements SolanaSendMemberChecks {
  constructor(
    @InjectModel(User.name)
    private readonly users: Model<User>,
    @InjectModel(SolanaAllowlistEntry.name)
    private readonly entries: Model<SolanaAllowlistEntry>,
    @InjectModel(SolanaWalletBinding.name)
    private readonly bindings: Model<SolanaWalletBinding>,
    private readonly marketAvailability: MarketAvailabilityService,
    private readonly countries: CountriesService,
  ) {}

  async check(input: {
    userId: Types.ObjectId;
    cluster: SolanaAllowlistCluster;
    recipient: string;
  }): Promise<SolanaSendMemberVerdict> {
    const user = (await this.users
      .findOne(
        { _id: input.userId },
        { wallet_frozen: 1, disabled: 1, market: 1 },
      )
      .lean()
      .exec()) as {
      wallet_frozen?: boolean;
      disabled?: boolean;
      market?: string;
    } | null;
    if (!user || user.wallet_frozen === true || user.disabled === true) {
      return { ok: false, kind: 'review', reviewReason: 'account_blocked' };
    }

    const [entry, memberBinding, recipientBinding] = await Promise.all([
      this.entries
        .findOne({ user_id: input.userId }, { _id: 0, wallet: 1 })
        .lean()
        .exec(),
      this.bindings
        .findOne(
          { user_id: input.userId },
          { _id: 0, user_id: 1, recipient: 1 },
        )
        .lean()
        .exec(),
      this.bindings
        .findOne(
          { recipient: input.recipient },
          { _id: 0, user_id: 1, recipient: 1 },
        )
        .lean()
        .exec(),
    ]);
    const view = (
      binding: { user_id: Types.ObjectId; recipient: string } | null,
    ) =>
      binding
        ? { user_id: String(binding.user_id), recipient: binding.recipient }
        : null;
    const allowlist = evaluateSolanaAllowlist({
      cluster: input.cluster,
      stage: 'send',
      userId: String(input.userId),
      entry: entry ?? null,
      memberBinding: view(memberBinding),
      recipientBinding: view(recipientBinding),
      recipient: input.recipient,
    });
    if (!allowlist.ok) {
      return { ok: false, kind: 'review', reviewReason: 'allowlist_removed' };
    }

    const market = parseIso2(user.market);
    const [availability, countries] = await Promise.all([
      this.marketAvailability.getAvailability(),
      this.countries.list(),
    ]);
    const valveOpen =
      market === undefined || isMarketWithdrawalEnabled(availability, market);
    if (
      !valveOpen ||
      !isPayoutRailAllowedForMarket(user.market, 'crypto', countries.countries)
    ) {
      return { ok: false, kind: 'hold', holdReason: 'settlements_paused' };
    }
    return { ok: true };
  }
}
