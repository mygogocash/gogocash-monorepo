import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  ADMIN_V2_WITHDRAWAL_DETAIL_ID_MESSAGE,
  ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE,
  adminV2WithdrawalDetail,
  type AdminV2WithdrawalDetail,
} from '@gogocash/contracts';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { liveCompanionMongoFilter } from 'src/withdraw/withdraw-dual-payout';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  assertInScope,
  isEmptyCountryAssignment,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;

/**
 * A missing market is Thailand's, the same fold `marketScopeFilter` uses
 * for the withdrawal queue. Any other two-letter code is that market.
 */
function scopeMarket(value: unknown): string {
  if (typeof value !== 'string') return 'TH';
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : 'TH';
}

/**
 * #5708 S18 slice 2: one parent withdrawal, read only. The companion amount
 * is a number. The stored account, name, phone, email, national id, address,
 * slip and token never leave this service: `adminV2WithdrawalDetail` is the
 * only object returned.
 */
@Injectable()
export class WithdrawalDetailService {
  constructor(
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
  ) {}

  async getOne(
    id: string,
    access: AdminGeoAccess,
  ): Promise<AdminV2WithdrawalDetail> {
    if (isEmptyCountryAssignment(access.countrySet)) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    if (!OBJECT_ID.test(id)) {
      throw new BadRequestException(ADMIN_V2_WITHDRAWAL_DETAIL_ID_MESSAGE);
    }
    const row = await this.withdrawModel.findOne({ _id: id }).lean().exec();
    if (!row) {
      throw new NotFoundException(ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE);
    }
    assertInScope([scopeMarket(row.market)], access.countrySet);
    if (row.parent_withdraw_id) {
      throw new NotFoundException(ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE);
    }
    const companion = await this.withdrawModel
      .findOne(liveCompanionMongoFilter(row._id))
      .select('amount_total')
      .lean()
      .exec();
    const detail = adminV2WithdrawalDetail(
      row,
      typeof companion?.amount_total === 'number'
        ? companion.amount_total
        : null,
    );
    if (!detail) {
      throw new NotFoundException(ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE);
    }
    return detail;
  }
}
