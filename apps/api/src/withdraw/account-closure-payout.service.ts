import {
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { isValidObjectId, Types } from 'mongoose';
import {
  evaluatePayoutIdentifier,
  isPayoutRailAllowedForMarket,
  SEEDED_COUNTRIES,
} from '@gogocash/contracts';

import { WriteFenceLostError } from 'src/common/scheduler-lock/scheduler-fence';
import { CountriesService } from 'src/countries/countries.service';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { UserService } from 'src/user/user.service';
import type { FxReadOptions } from 'src/utils/helper';
import {
  ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  type AccountClosurePayoutAnswer,
  type AccountClosurePayoutOutcome,
  type AccountClosurePayoutPlan,
  type AccountClosurePayoutSkipReason,
  closurePayoutAmountThb,
  closurePayoutSkipReasonOf,
  isAccountClosureBalanceChangedError,
  isAccountClosurePayoutEnabled,
  pickClosurePayoutMethod,
  resolveClosurePayoutFilingSlot,
  toAccountClosurePayoutAnswer,
} from './account-closure-payout';
import {
  type AccountClosurePayoutCancelOutcome,
  findClosurePayoutsOfCancelledDeletions,
} from './account-closure-payout-cancel';
import {
  type AccountClosureMember,
  AccountClosurePayoutPort,
} from './account-closure-payout.port';
import { CreateWithdrawDto } from './dto/create-withdraw.dto';
import { isPayoutValidationEnforced } from './dto/payout.validators';
import { resolveBaseWithdrawFee } from './resolve-withdraw-fee';
import {
  WithdrawalsBrakeError,
  isWithdrawalRequestsEnabledForMarket,
  isWithdrawalsEnabled,
} from './withdraw-gate';
import { BALANCE_READ_FX, WithdrawService } from './withdraw.service';

/** #5862 L-6: one daily sweep's counts (no member is named). */
export type AccountClosurePayoutSweepCounts = {
  found: number;
  rejected: number;
  /** Kept as they are: asked to delete again, already released, or sent. */
  kept: number;
  failed: number;
};

/**
 * The member reference every closure log line carries (#3113 slice 2, slice 1
 * review LOW 4): the last 6 characters of the member id, the `userRef` the
 * withdrawal ops alerts already carry. Support can match it to a member. It is
 * never an email, a phone number, a name or bank details.
 */
function closureUserRef(userId: string): string {
  return String(userId).slice(-6);
}

/**
 * #3113 decision 17: files the account-closure payout (rules in
 * account-closure-payout.ts).
 *
 * UserModule cannot import this module (WithdrawModule > PointModule >
 * PartnerModule > UserModule would become a cycle), so this service hands
 * `fileForDeletion` to UserService at boot, and `requestAccountDeletion` runs
 * it after the deletion is scheduled.
 *
 * The balance is the withdraw gate's own (`WithdrawService.checkWithdraw`, the
 * Confirmed figure `POST /withdraw/check` reports), and the payout is a normal
 * `createBankTransfer` with the closure option, so the balance check, the
 * returned-account block, the per-member serialisation and the accountant's
 * alert are the ones every bank withdrawal gets. Logs carry the outcome, the
 * reason and `userRef` (closureUserRef), never a full id, a name or bank
 * details (PDPA).
 */
@Injectable()
export class AccountClosurePayoutService implements OnModuleInit {
  private readonly logger = new Logger(AccountClosurePayoutService.name);

  /**
   * #6405 Part 20a: the plan's member, closure-key and method reads go
   * through `store` (AccountClosurePayoutPort). Part 20b: so does the daily
   * sweep's read (`findClosurePayoutsOfCancelledDeletions`).
   */
  constructor(
    private readonly store: AccountClosurePayoutPort,
    private readonly withdrawService: WithdrawService,
    private readonly marketAvailability: MarketAvailabilityService,
    private readonly userService: UserService,
    @Optional() private readonly countries?: CountriesService,
  ) {}

  onModuleInit(): void {
    this.userService.setAccountClosurePayout((userId) =>
      this.fileForDeletion(userId),
    );
    // #5862 R-L6: a cancelled deletion takes its unsent closure payout back.
    this.userService.setAccountClosurePayoutCancel((userId) =>
      this.cancelForDeletion(userId),
    );
    // #5862 review round 1, L-6: and the daily deletion run takes back one
    // whose cancel failed to.
    this.userService.setAccountClosurePayoutSweep(() =>
      this.sweepCancelledDeletions(),
    );
  }

  /**
   * #5862 review round 1, L-6: run by `UserService.purgeDueAccountDeletions`,
   * the daily deletion run. Rejects, one member at a time, every still-unsent
   * closure payout whose deletion was cancelled
   * (`findClosurePayoutsOfCancelledDeletions`), through the same reject as the
   * cancel with `source: 'daily_sweep'` on its activity row. Idempotent: a
   * rejected payout leaves the set, and a second run finds nothing. One
   * member's error is logged with the error class and `userRef` and never
   * stops the next. Not gated on the switch, as the cancel is not.
   *
   * #6358 Part 2 D: the one exception is `WriteFenceLostError`, a reject
   * refused by the scheduler write fence (the cron's run lost the lock). It
   * wrote nothing, so the sweep ends there with one
   * `scheduler_fence_refused` warning and the counts so far.
   *
   * #6758: the sweep runs on the worker, so it reads the master brake
   * (`WITHDRAWALS_ENABLED=false`) in the worker's own environment: when it
   * starts (then it reads and rejects nothing), before each member, and as
   * the last step of each reject's transaction
   * (`rejectPendingAccountClosurePayout`), which aborts that reject whole.
   * Each case ends the sweep with one warning naming the brake. A payout it
   * leaves is taken back by the first daily run after the brake is lifted.
   */
  async sweepCancelledDeletions(): Promise<AccountClosurePayoutSweepCounts> {
    if (!isWithdrawalsEnabled()) {
      this.logger.warn(
        'account_closure_payout sweep skipped WITHDRAWALS_ENABLED=false',
      );
      return { found: 0, rejected: 0, kept: 0, failed: 0 };
    }
    const memberIds = await findClosurePayoutsOfCancelledDeletions(this.store);
    const counts: AccountClosurePayoutSweepCounts = {
      found: memberIds.length,
      rejected: 0,
      kept: 0,
      failed: 0,
    };
    let fenceRefused = false;
    let braked = false;
    for (const userId of memberIds) {
      // #6758: before each member, so a brake set while the sweep runs stops
      // it before the next reject.
      if (!isWithdrawalsEnabled()) {
        braked = true;
        break;
      }
      try {
        const outcome =
          await this.withdrawService.rejectAccountClosurePayoutOnCancel(
            userId,
            'daily_sweep',
          );
        if (outcome.kind === 'rejected') {
          counts.rejected += 1;
          this.logger.log(
            `account_closure_payout cancelled source=daily_sweep userRef=${closureUserRef(userId)}`,
          );
        } else {
          counts.kept += 1;
        }
      } catch (error) {
        // #6358 Part 2 D: the scheduler lock changed hands since the run
        // started. That reject wrote nothing, and every later one would be
        // refused too: the process holding the lock now runs the sweep.
        if (error instanceof WriteFenceLostError) {
          fenceRefused = true;
          break;
        }
        // #6758: the brake was set while this reject ran. Its transaction
        // was aborted, so nothing of it committed; not a failed member.
        if (error instanceof WithdrawalsBrakeError) {
          braked = true;
          break;
        }
        counts.failed += 1;
        this.logger.error(
          `account_closure_payout sweep_failed ${
            error instanceof Error ? error.name : 'unknown error'
          } userRef=${closureUserRef(userId)}`,
        );
      }
    }
    if (braked) {
      this.logger.warn(
        `account_closure_payout sweep stopped WITHDRAWALS_ENABLED=false found=${counts.found} rejected=${counts.rejected} kept=${counts.kept} failed=${counts.failed}`,
      );
    } else if (fenceRefused) {
      this.logger.warn(
        `account_closure_payout sweep scheduler_fence_refused found=${counts.found} rejected=${counts.rejected} kept=${counts.kept} failed=${counts.failed}`,
      );
    } else if (counts.found > 0) {
      this.logger.log(
        `account_closure_payout sweep found=${counts.found} rejected=${counts.rejected} kept=${counts.kept} failed=${counts.failed}`,
      );
    }
    return counts;
  }

  /**
   * #5862 R-L6: called by `UserService.cancelAccountDeletion` after the
   * deletion is cleared. Rejects the member's closure payout while it is still
   * unsent (account-closure-payout-cancel.ts), and leaves an approved or paid
   * one to the accountant with a warning. Not gated on the switch: a payout
   * filed while it was on is still taken back after it is turned off. Logs
   * carry the outcome, the status and `userRef` only.
   */
  async cancelForDeletion(
    userId: string,
  ): Promise<AccountClosurePayoutCancelOutcome> {
    const outcome =
      await this.withdrawService.rejectAccountClosurePayoutOnCancel(userId);
    if (outcome.kind === 'rejected') {
      this.logger.log(
        `account_closure_payout cancelled userRef=${closureUserRef(userId)}`,
      );
    } else if (outcome.kind === 'left') {
      this.logger.warn(
        `account_closure_payout left_on_cancel status=${outcome.status} userRef=${closureUserRef(userId)}`,
      );
    }
    return outcome;
  }

  /**
   * What a closure payout would be now, without filing it. `fx` is for the
   * display read only (`answer`). The filing passes none, so its balance read
   * waits for a fresh rate table like every withdrawal gate (#3928).
   */
  async plan(
    userId: string,
    fx?: FxReadOptions,
  ): Promise<AccountClosurePayoutPlan> {
    return (await this.planWithSlot(userId, await this.loadMember(userId), fx))
      .plan;
  }

  /**
   * #3113 slice 2: the answer the app's "withdraw first" step reads before a
   * deletion (`GET /withdraw/account-closure-payout`). It is `plan()`, the
   * plan the filing runs, read with the wallet's display FX policy as
   * `POST /withdraw/check` reads it, and mapped by
   * `toAccountClosurePayoutAnswer`. It works with no deletion pending and
   * whatever the switch says; `files_on_delete` carries the switch. A balance
   * that cannot be read is an error here, as it is on `POST /withdraw/check`.
   */
  async answer(userId: string): Promise<AccountClosurePayoutAnswer> {
    if (!userId || !isValidObjectId(userId)) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    return toAccountClosurePayoutAnswer(
      await this.plan(userId, BALANCE_READ_FX),
      isAccountClosurePayoutEnabled(),
    );
  }

  /**
   * Called by `UserService.requestAccountDeletion` after the schedule is
   * written. Files nothing unless the switch is on and a deletion is pending.
   */
  async fileForDeletion(userId: string): Promise<AccountClosurePayoutOutcome> {
    if (!isAccountClosurePayoutEnabled()) {
      return { kind: 'skipped', reason: 'switch_off' };
    }
    try {
      // Bounded single re-plan when locked balance changed after pre-lock read
      // (e.g. prior attempt released between plan's checkWithdraw and lock).
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const member = await this.loadMember(userId);
        if (!(member.deletion_requested_at instanceof Date)) {
          return this.skip('not_pending_deletion', userId);
        }
        const planned = await this.planWithSlot(userId, member);
        if (planned.plan.kind === 'not_payable') {
          return this.skip(planned.plan.reason, userId);
        }
        const { plan, idempotencyKey } = planned;
        const dto: CreateWithdrawDto = {
          account_name: plan.method.account_name,
          account_number: plan.method.account_number,
          bank_name: plan.method.bank_name,
          amount_net: plan.amount,
          amount_total: plan.amount,
          currency: 'THB',
        };
        try {
          const result = await this.withdrawService.createBankTransfer(
            dto,
            userId,
            idempotencyKey,
            { accountClosure: true },
          );
          const replayed = result.reused === true;
          this.logger.log(
            `account_closure_payout filed replayed=${replayed} userRef=${closureUserRef(userId)}`,
          );
          return {
            kind: 'filed',
            withdrawId: String(result.data._id),
            amount: plan.amount,
            currency: 'THB',
            replayed,
          };
        } catch (innerError) {
          if (
            attempt === 0 &&
            isAccountClosureBalanceChangedError(innerError)
          ) {
            continue;
          }
          throw innerError;
        }
      }
      return this.skip('balance_changed', userId);
    } catch (error) {
      const reason = closurePayoutSkipReasonOf(error);
      if (reason) return this.skip(reason, userId);
      throw error;
    }
  }

  private skip(
    reason: AccountClosurePayoutSkipReason,
    userId: string,
  ): AccountClosurePayoutOutcome {
    this.logger.warn(
      `account_closure_payout skipped reason=${reason} userRef=${closureUserRef(userId)}`,
    );
    return { kind: 'skipped', reason };
  }

  private notPayable(
    reason: AccountClosurePayoutSkipReason,
    amount = 0,
    minWithdraw: number | null = null,
  ): {
    plan: Extract<AccountClosurePayoutPlan, { kind: 'not_payable' }>;
    idempotencyKey: null;
  } {
    return {
      plan: {
        kind: 'not_payable',
        reason,
        amount,
        currency: 'THB',
        minWithdraw,
      },
      idempotencyKey: null,
    };
  }

  private async loadMember(userId: string): Promise<AccountClosureMember> {
    const member = await this.store.closureMember(new Types.ObjectId(userId));
    if (!member) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    return member;
  }

  private async planWithSlot(
    userId: string,
    member: AccountClosureMember,
    fx?: FxReadOptions,
  ): Promise<
    | {
        plan: Extract<AccountClosurePayoutPlan, { kind: 'payable' }>;
        idempotencyKey: string;
      }
    | {
        plan: Extract<AccountClosurePayoutPlan, { kind: 'not_payable' }>;
        idempotencyKey: null;
      }
  > {
    if (member.anonymized_at) return this.notPayable('anonymized');
    if (member.wallet_frozen === true) return this.notPayable('wallet_frozen');
    const market =
      typeof member.market === 'string' && member.market.trim()
        ? member.market
        : undefined;
    const countries = this.countries
      ? (await this.countries.list()).countries
      : SEEDED_COUNTRIES;
    if (!isPayoutRailAllowedForMarket(market, 'bank', countries)) {
      return this.notPayable('no_bank_rail');
    }
    // #3113 slice 2: the balance step's read passes the wallet's display FX
    // policy (BALANCE_READ_FX). The filing passes none and keeps the default.
    const balance = fx
      ? await this.withdrawService.checkWithdraw(userId, undefined, fx)
      : await this.withdrawService.checkWithdraw(userId);
    const amount = closurePayoutAmountThb(balance.netAmountTHB);
    // Resolved before the zero check, so every plan after the balance read
    // carries the live minimum the balance step words its line with.
    const { minWithdraw } = resolveBaseWithdrawFee(
      balance.fee,
      'THB',
      market,
      countries,
    );
    if (amount <= 0) return this.notPayable('no_balance', 0, minWithdraw);
    if (amount < minWithdraw) {
      return this.notPayable('below_minimum', amount, minWithdraw);
    }
    const ownerId = new Types.ObjectId(userId);
    const priorPayouts = await this.store.filedClosurePayouts(
      ownerId,
      ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
    );
    const slot = resolveClosurePayoutFilingSlot(
      priorPayouts,
      ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
    );
    if (slot.kind === 'blocked') {
      return this.notPayable('already_filed', amount, minWithdraw);
    }
    const method = pickClosurePayoutMethod(
      await this.store.savedMethods(ownerId),
    );
    if (!method) {
      return this.notPayable('no_bank_method', amount, minWithdraw);
    }
    if (
      isPayoutValidationEnforced() &&
      evaluatePayoutIdentifier({
        accountName: method.account_name,
        bankName: method.bank_name,
        accountNumber: method.account_number,
      }).ok !== true
    ) {
      return this.notPayable('payout_details_invalid', amount, minWithdraw);
    }
    if (
      !isWithdrawalRequestsEnabledForMarket(
        market,
        await this.marketAvailability.getAvailability(),
      )
    ) {
      return this.notPayable('withdrawals_paused', amount, minWithdraw);
    }
    return {
      plan: { kind: 'payable', amount, currency: 'THB', minWithdraw, method },
      idempotencyKey: slot.idempotencyKey,
    };
  }
}
