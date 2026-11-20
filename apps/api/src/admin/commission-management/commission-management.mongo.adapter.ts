import { Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';

import { plainRows } from 'src/offer/offer-plain-rows';
import {
  manualFeeFlagBefore,
  manualFeeFlagPercent,
} from 'src/offer/program-fee-mode';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  countrySetInClause,
  type AdminCountrySet,
} from '../scope/admin-geo-scope';
import {
  CommissionManagementPort,
  type CommissionProgrammeRow,
} from './commission-management.port';

const programmeRow = (row: unknown) =>
  plainRows([row])[0] as CommissionProgrammeRow;

/**
 * #6402 Part 41: the MongoDB side of `CommissionManagementPort`, and the only
 * file of `admin/commission-management` that injects a model. Each call is
 * the one `CommissionManagementService` sent before the move: the same
 * filter (keys in the same order), sort, limit and lean read, each awaited
 * the same way (no `.exec()`, no options, no `maxTimeMS`), and the two
 * writes' `updateOne` with the same `$set` and no options, their results
 * read by nothing, as before. The Manual fee flag's reads stay the helpers
 * of `offer/program-fee-mode.ts`, which log and swallow a failure. A write's
 * id is the hex text of the programme's `_id`; Mongoose casts it back to the
 * ObjectId the old code sent. Rows leave through `plainRows`.
 */
@Injectable()
export class MongoCommissionManagementAdapter extends CommissionManagementPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    // #4969: Fee Structure for the Manual fee flag, in AdminModule. Optional
    // only for hand-built specs, as it was on the service.
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {
    super();
  }

  async findBrandRows(
    source: string | null,
    countrySet: AdminCountrySet,
  ): Promise<CommissionProgrammeRow[]> {
    const query: Record<string, unknown> = {
      disabled: { $ne: true },
      status: { $ne: 'rejected' },
    };
    if (source) {
      query.source = source;
    } else {
      query.source = { $in: ['involve', 'optimise'] };
    }
    const countryClause = countrySetInClause(countrySet);
    if (countryClause) {
      Object.assign(query, countryClause);
    }

    const offers = await this.offerModel
      .find(query)
      .sort({ offer_name_display: 1, offer_name: 1 })
      .limit(200)
      .lean();
    return plainRows(offers) as CommissionProgrammeRow[];
  }

  async findProgramme(id: string): Promise<CommissionProgrammeRow | null> {
    if (!isValidObjectId(id)) return null;
    const offer = await this.offerModel.findById(new Types.ObjectId(id)).lean();
    return offer ? programmeRow(offer) : null;
  }

  async saveAppLink(id: string, deeplink: string): Promise<void> {
    await this.offerModel.updateOne(
      { _id: id },
      { $set: { app_deeplink: deeplink } },
    );
  }

  manualFeePercent(): Promise<number | undefined> {
    return manualFeeFlagPercent(this.feeRateModel);
  }

  async manualFeeBefore(
    id: string,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null> {
    const before = await manualFeeFlagBefore(
      this.offerModel,
      { _id: id },
      feePercent,
    );
    return before ? programmeRow(before) : null;
  }

  async savePartnerRefresh(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<void> {
    await this.offerModel.updateOne({ _id: id }, { $set: patch });
  }
}

export const COMMISSION_MANAGEMENT_PORT_PROVIDER = {
  provide: CommissionManagementPort,
  useClass: MongoCommissionManagementAdapter,
};
