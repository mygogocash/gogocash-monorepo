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
    let updated: unknown;
    try {
      updated = await this.withdrawMethodModel.findOneAndUpdate(
        mongoFilter({
          _id: requireObjectId(id),
          user_id: requireObjectId(userId, 'user id'),
        }),
        mongoSetUpdate(patch),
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
