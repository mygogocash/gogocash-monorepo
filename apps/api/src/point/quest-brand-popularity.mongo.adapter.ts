import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, PipelineStage } from 'mongoose';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  mostConvertingMerchantsPipeline,
  type BrandPopularityRow,
} from './quest-brand-popularity';
import { QuestBrandPopularityPort } from './quest-brand-popularity.port';

/**
 * `QuestBrandPopularityPort` on MongoDB (#6403 Part 2a). It sends the
 * aggregation the catalogue sent before the move, call for call: the same
 * pipeline from `mostConvertingMerchantsPipeline`, with no option added, run
 * with `.exec()`. Conversion belongs to the withdraw module; this adapter is
 * the only file of the catalogue that injects it. A store error is rethrown
 * as it came: the catalogue decides what a failed ranking means.
 */
@Injectable()
export class MongoQuestBrandPopularityAdapter extends QuestBrandPopularityPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
  ) {
    super();
  }

  async mostConvertingMerchants(limit: number): Promise<BrandPopularityRow[]> {
    return (await this.conversionModel
      .aggregate(
        mostConvertingMerchantsPipeline({
          limit,
        }) as unknown as PipelineStage[],
      )
      .exec()) as BrandPopularityRow[];
  }
}

export const QUEST_BRAND_POPULARITY_PORT_PROVIDER: Provider = {
  provide: QuestBrandPopularityPort,
  useClass: MongoQuestBrandPopularityAdapter,
};
