import {
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  evaluatePayoutIdentifier,
  isPayoutRailAllowedForMarket,
  SEEDED_COUNTRIES,
} from '@gogocash/contracts';

import { CountriesService } from 'src/countries/countries.service';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { User } from 'src/user/schemas/user.schema';
import { UserService } from 'src/user/user.service';
import {
  ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  type AccountClosurePayoutOutcome,
  type AccountClosurePayoutPlan,
  type AccountClosurePayoutSkipReason,
  closurePayoutAmountThb,
  closurePayoutSkipReasonOf,
  isAccountClosurePayoutEnabled,
  pickClosurePayoutMethod,
} from './account-closure-payout';
import { CreateWithdrawDto } from './dto/create-withdraw.dto';
import { isPayoutValidationEnforced } from './dto/payout.validators';
import { resolveBaseWithdrawFee } from './resolve-withdraw-fee';
import { Withdraw } from './schemas/withdraw.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import { isWithdrawalRequestsEnabledForMarket } from './withdraw-gate';
import { WithdrawService } from './withdraw.service';

type ClosureMember = {
  market?: unknown;
  wallet_frozen?: unknown;
  anonymized_at?: unknown;
  deletion_requested_at?: unknown;
};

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
 * alert are the ones every bank withdrawal gets. Logs carry the outcome and
 * reason only, never an id or bank details (PDPA).
 */
@Injectable()
export class AccountClosurePayoutService implements OnModuleInit {
  private readonly logger = new Logger(AccountClosurePayoutService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel: Model<WithdrawMethod>,
    private readonly withdrawService: WithdrawService,
    private readonly marketAvailability: MarketAvailabilityService,
    private readonly userService: UserService,
    @Optional() private readonly countries?: CountriesService,
  ) {}

  onModuleInit(): void {
    this.userService.setAccountClosurePayout((userId) =>
      this.fileForDeletion(userId),
    );
  }

  /** What a closure payout would be now, without filing it. */
  async plan(userId: string): Promise<AccountClosurePayoutPlan> {
    return this.planFor(userId, await this.loadMember(userId));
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
      const member = await this.loadMember(userId);
      if (!(member.deletion_requested_at instanceof Date)) {
        return this.skip('not_pending_deletion');
      }
      const plan = await this.planFor(userId, member);
      if (plan.kind === 'not_payable') return this.skip(plan.reason);
      const dto: CreateWithdrawDto = {
        account_name: plan.method.account_name,
        account_number: plan.method.account_number,
        bank_name: plan.method.bank_name,
        amount_net: plan.amount,
        amount_total: plan.amount,
        currency: 'THB',
      };
      const result = await this.withdrawService.createBankTransfer(
        dto,
        userId,
        ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        { accountClosure: true },
      );
      const replayed = result.reused === true;
      this.logger.log(`account_closure_payout filed replayed=${replayed}`);
      return {
        kind: 'filed',
        withdrawId: String(result.data._id),
        amount: plan.amount,
        currency: 'THB',
        replayed,
      };
    } catch (error) {
      const reason = closurePayoutSkipReasonOf(error);
      if (reason) return this.skip(reason);
      throw error;
    }
  }

  private skip(
    reason: AccountClosurePayoutSkipReason,
  ): AccountClosurePayoutOutcome {
    this.logger.warn(`account_closure_payout skipped reason=${reason}`);
    return { kind: 'skipped', reason };
  }

  private notPayable(
    reason: AccountClosurePayoutSkipReason,
    amount = 0,
  ): AccountClosurePayoutPlan {
    return { kind: 'not_payable', reason, amount, currency: 'THB' };
  }

  private async loadMember(userId: string): Promise<ClosureMember> {
    const member = (await this.userModel
      .findById(new Types.ObjectId(userId), {
        market: 1,
        wallet_frozen: 1,
        anonymized_at: 1,
        deletion_requested_at: 1,
      })
      .lean()) as ClosureMember | null;
    if (!member) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    return member;
  }

  private async planFor(
    userId: string,
    member: ClosureMember,
  ): Promise<AccountClosurePayoutPlan> {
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
    const balance = await this.withdrawService.checkWithdraw(userId);
    const amount = closurePayoutAmountThb(balance.netAmountTHB);
    if (amount <= 0) return this.notPayable('no_balance');
    const { minWithdraw } = resolveBaseWithdrawFee(
      balance.fee,
      'THB',
      market,
      countries,
    );
    if (amount < minWithdraw) return this.notPayable('below_minimum', amount);
    const ownerId = new Types.ObjectId(userId);
    const existing = await this.withdrawModel
      .findOne(
        {
          user_id: ownerId,
          idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        },
        { _id: 1 },
      )
      .lean();
    if (existing) {
      return this.notPayable('already_filed', amount);
    }
    const method = pickClosurePayoutMethod(
      await this.withdrawMethodModel.find({ user_id: ownerId }).lean(),
    );
    if (!method) return this.notPayable('no_bank_method', amount);
    if (
      isPayoutValidationEnforced() &&
      evaluatePayoutIdentifier({
        accountName: method.account_name,
        bankName: method.bank_name,
        accountNumber: method.account_number,
      }).ok !== true
    ) {
      return this.notPayable('payout_details_invalid', amount);
    }
    if (
      !isWithdrawalRequestsEnabledForMarket(
        market,
        await this.marketAvailability.getAvailability(),
      )
    ) {
      return this.notPayable('withdrawals_paused', amount);
    }
    return { kind: 'payable', amount, currency: 'THB', minWithdraw, method };
  }
}
