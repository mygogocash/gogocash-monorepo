import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { SEEDED_COUNTRIES } from '@gogocash/contracts';
import { User } from 'src/user/schemas/user.schema';
import { CountriesService } from 'src/countries/countries.service';
import { thaiBanks } from 'src/utils/helper';
import {
  mongoEq,
  mongoFilter,
  mongoSetUpdate,
  requireObjectId,
  requireTrimmedString,
} from 'src/common/mongo-query';
import { CreateWithdrawMethod } from './dto/update-withdraw.dto';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import { Withdraw } from './schemas/withdraw.schema';
import { payoutCorrectionSatisfiedBy } from './payout-detail-correction';
import { WITHDRAW_RETURNED } from './withdraw-status';
import {
  isSamePayoutAccount,
  isUnfixedReturnedParent,
  payoutAccountKey,
  unfixedReturnedTransferFilter,
  withdrawRowAccount,
} from './withdraw-returned';
import { assertPayoutRailAllowedForMarket } from './withdraw-gate';

const WITHDRAW_METHOD_DUPLICATE_CODE = 'WITHDRAW_METHOD_DUPLICATE';
const WITHDRAW_METHOD_DUPLICATE_MESSAGE =
  'This payout method is already saved.';

function isMongoDuplicateKeyError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Stable 409 for a payout method the member already saved. Shared with
 * WithdrawService.correctPayoutDetails, which can hit the same unique index.
 */
export function withdrawMethodDuplicateConflict(): ConflictException {
  return new ConflictException({
    code: WITHDRAW_METHOD_DUPLICATE_CODE,
    message: WITHDRAW_METHOD_DUPLICATE_MESSAGE,
  });
}

/**
 * Saved payout methods (create, read, list, update, delete) and the Thai bank
 * reference list behind `/withdraw/methods` and `/withdraw/banks`. No money
 * moves here and nothing runs inside a Mongo transaction.
 *
 * Extracted verbatim from WithdrawService (review item F16).
 */
@Injectable()
export class WithdrawMethodService {
  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(WithdrawMethod.name)
    private withdrawMethodModel: Model<WithdrawMethod>,
    @Optional() private readonly countries?: CountriesService,
    // Lifts a returned transfer's withdraw block when the member fixes the
    // flagged account here (#3113). Optional only so hand-built test
    // constructions keep compiling; WithdrawModule registers the model.
    @Optional()
    @InjectModel(Withdraw.name)
    private readonly withdrawModel?: Model<Withdraw>,
  ) {}

  /**
   * Runtime payout rails. Missing CountriesService (unit tests that
   * construct this class by hand) falls back to the seeded merchandising
   * tenants. Production always injects the registry so Create country can
   * open crypto for a new ISO-2 without a binary bump.
   */
  private async payoutRailCountries() {
    return this.countries
      ? (await this.countries.list()).countries
      : SEEDED_COUNTRIES;
  }

  async createWithdrawMethod(
    createWithdrawMethod: CreateWithdrawMethod,
    id: string,
  ) {
    if (typeof id !== 'string') {
      throw new BadRequestException('The user id you provided is not valid.');
    }
    const authenticatedUserId = requireObjectId(id, 'user id');

    const rawAccountNo: unknown = createWithdrawMethod?.account_no;
    if (typeof rawAccountNo !== 'string') {
      throw new BadRequestException(
        'The account number you provided is not valid.',
      );
    }
    const accountNo = requireTrimmedString(
      rawAccountNo,
      rawAccountNo.length,
      'account number',
    );
    if (accountNo !== rawAccountNo || !/^[0-9]+$/.test(accountNo)) {
      throw new BadRequestException(
        'The account number you provided is not valid.',
      );
    }

    const user = await this.userModel.findOne({
      _id: authenticatedUserId,
    });
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    // #1906 — refuse to persist a Thai fiat payout method for a market with no
    // fiat rail. Blocking only the withdrawal would still let a VN member save
    // a Thai bank account and believe it is a usable payout destination.
    assertPayoutRailAllowedForMarket(
      (user as { market?: string }).market,
      'bank',
      await this.payoutRailCountries(),
    );
    const ownerId = new Types.ObjectId(user._id);
    const checkDup = await this.withdrawMethodModel.findOne({
      account_no: mongoEq(accountNo),
      user_id: ownerId,
    });
    if (checkDup) {
      throw withdrawMethodDuplicateConflict();
    }
    let dt: unknown;
    try {
      dt = await this.withdrawMethodModel.create({
        account_no: accountNo,
        account_name: createWithdrawMethod.account_name,
        bank_name: createWithdrawMethod.bank_name,
        bank_code: createWithdrawMethod.bank_code,
        is_default: createWithdrawMethod.is_default,
        user_id: ownerId,
      });
    } catch (error) {
      // The pre-check keeps the common response cheap, while the compound
      // unique index is the authority for concurrent writers.
      if (isMongoDuplicateKeyError(error)) {
        throw withdrawMethodDuplicateConflict();
      }
      throw error;
    }
    return {
      message: 'Withdraw method created',
      data: dt,
      status: 'success',
    };
  }

  /**
   * Returned bank transfers (#3113) to the account this saved method held
   * before the edit, split into those the edit fixes (every flagged field
   * changes) and those it does not. Only a method the admin flagged is
   * looked at; an ordinary edit reads no withdrawal. Parent rows only, matched
   * as one account by `isSamePayoutAccount` (the digits; a PromptPay phone with
   * or without its leading 0): a MyCashback half is fixed with its parent, and
   * a return to another account is not this method's.
   */
  private async returnedTransfersFixedBy(
    ownerFilter: Record<string, unknown>,
    userId: string,
    patch: Partial<CreateWithdrawMethod>,
  ): Promise<{ fixedIds: Types.ObjectId[]; unfixed: number }> {
    const none = { fixedIds: [] as Types.ObjectId[], unfixed: 0 };
    if (!this.withdrawModel) return none;
    const previous = (await this.withdrawMethodModel.findOne(ownerFilter)) as
      (Partial<WithdrawMethod> & { needs_update_at?: Date | null }) | null;
    if (!previous?.needs_update_at || !payoutAccountKey(previous.account_no)) {
      return none;
    }
    const rows = (
      await this.withdrawModel
        .find(
          mongoFilter(
            unfixedReturnedTransferFilter(requireObjectId(userId, 'user id')),
          ),
        )
        .exec()
    ).filter(
      (row) =>
        isUnfixedReturnedParent(row) &&
        isSamePayoutAccount(withdrawRowAccount(row), {
          accountNumber: previous.account_no,
          bankName: previous.bank_name,
        }),
    );
    const next = {
      account_number: String(patch.account_no ?? previous.account_no ?? ''),
      account_name: String(patch.account_name ?? previous.account_name ?? ''),
      bank_name: String(patch.bank_name ?? previous.bank_name ?? ''),
    };
    const fixedIds: Types.ObjectId[] = [];
    let unfixed = 0;
    for (const row of rows) {
      if (payoutCorrectionSatisfiedBy(row, next)) {
        fixedIds.push(row._id as Types.ObjectId);
      } else {
        unfixed += 1;
      }
    }
    return { fixedIds, unfixed };
  }

  getBankList() {
    return thaiBanks;
  }

  // V-3: scope by owner so a member can only read their OWN saved payout method
  // (was findById on a raw id — any user could read another's bank details).
  getMethodId(id: string, userId: string) {
    if (!isValidObjectId(id)) return null;
    return this.withdrawMethodModel.findOne({
      _id: new Types.ObjectId(id),
      user_id: new Types.ObjectId(userId),
    });
  }

  async getMethodList(id: string) {
    const user = await this.userModel.findOne({
      _id: new Types.ObjectId(id),
    });
    if (!user) {
      throw new UnauthorizedException({ message: 'User not found' });
    }
    return this.withdrawMethodModel.find({
      user_id: new Types.ObjectId(user._id),
    });
  }

  // V-3: scope the delete to the owner so a member cannot delete another user's
  // saved payout method by guessing its _id (atomic findOneAndDelete).
  deleteMethodData(id: string, userId: string) {
    if (!isValidObjectId(id)) return null;
    return this.withdrawMethodModel.findOneAndDelete({
      _id: new Types.ObjectId(id),
      user_id: new Types.ObjectId(userId),
    });
  }

  // V-3: scope the update to the owner so a member cannot overwrite another
  // user's bank details (payout-redirect) by guessing its _id.
  async updateMethodData(
    id: string,
    userId: string,
    updateData: Partial<CreateWithdrawMethod>,
  ) {
    // A bad/non-owned id must fail loudly, not resolve to `null` — the client
    // reads the returned record, so a silent null looks like a lost save.
    if (!isValidObjectId(id)) {
      throw new NotFoundException('Withdraw method not found');
    }
    const patch: Partial<CreateWithdrawMethod> = {};
    if (updateData.account_no !== undefined) {
      patch.account_no = updateData.account_no;
    }
    if (updateData.account_name !== undefined) {
      patch.account_name = updateData.account_name;
    }
    if (updateData.bank_name !== undefined) {
      patch.bank_name = updateData.bank_name;
    }
    if (updateData.bank_code !== undefined) {
      patch.bank_code = updateData.bank_code;
    }
    if (updateData.is_default !== undefined) {
      patch.is_default = updateData.is_default;
    }
    // #3113: editing the account itself is the member fixing a method a
    // returned transfer flagged. The default toggle alone fixes nothing.
    const identifiersChanged =
      patch.account_no !== undefined ||
      patch.account_name !== undefined ||
      patch.bank_name !== undefined ||
      patch.bank_code !== undefined;
    const ownerFilter = mongoFilter({
      _id: requireObjectId(id),
      user_id: requireObjectId(userId, 'user id'),
    });
    const returnFix = identifiersChanged
      ? await this.returnedTransfersFixedBy(ownerFilter, userId, patch)
      : { fixedIds: [], unfixed: 0 };
    let updated: unknown;
    try {
      updated = await this.withdrawMethodModel.findOneAndUpdate(
        ownerFilter,
        mongoSetUpdate({
          ...patch,
          // The flag clears only when every return it stands for is fixed by
          // this edit, so the flag and the withdraw block never disagree.
          ...(identifiersChanged && returnFix.unfixed === 0
            ? { needs_update_at: null, needs_update_reason: null }
            : {}),
        }),
        { returnDocument: 'after' },
      );
    } catch (error) {
      if (isMongoDuplicateKeyError(error)) {
        throw withdrawMethodDuplicateConflict();
      }
      throw error;
    }
    // No match means the method does not exist or is not owned by this caller.
    if (!updated) {
      throw new NotFoundException('Withdraw method not found');
    }
    if (returnFix.fixedIds.length > 0 && this.withdrawModel) {
      // After the method write on purpose: if this write fails, the block on
      // the old account stays (fail closed) and the correction panel still
      // offers the fix. Conditional on the row still being an unfixed return.
      // The MyCashback halves that came back with these parents are fixed in
      // the same write.
      await this.withdrawModel.updateMany(
        mongoFilter({
          user_id: requireObjectId(userId, 'user id'),
          status: WITHDRAW_RETURNED,
          return_fixed_at: null,
          $or: [
            { _id: { $in: returnFix.fixedIds } },
            { parent_withdraw_id: { $in: returnFix.fixedIds } },
          ],
        }),
        mongoSetUpdate({ return_fixed_at: new Date() }),
      );
    }
    // Match createWithdrawMethod's envelope so the client reads the same
    // `{ message, data, status }` shape on both create and edit (issue: edit
    // save returned the bare document, so `response.data` was undefined).
    return {
      message: 'Withdraw method updated',
      data: updated,
      status: 'success',
    };
  }
}
