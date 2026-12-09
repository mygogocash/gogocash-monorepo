import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';

import {
  QuestReferralProgrammePort,
  type QuestReferralProgrammeRow,
} from './quest-referral-programme.port';
import { PostgresQuestReferralProgrammeAdapter } from './quest-referral-programme.postgres.adapter';

@Injectable()
export class MongoQuestReferralProgrammeAdapter extends QuestReferralProgrammePort {
  constructor(
    @InjectModel(ReferralProgramme.name)
    private readonly programmeModel: Model<ReferralProgramme>,
  ) {
    super();
  }

  /**
   * The read the module's provider factories sent before #6403 Part 9d:
   * `findOne()` with no filter, projection, sort or session, lean, awaited
   * bare.
   */
  async readProgramme(): Promise<QuestReferralProgrammeRow | null> {
    return (await this.programmeModel
      .findOne()
      .lean()) as unknown as QuestReferralProgrammeRow | null;
  }
}

export const QUEST_REFERRAL_PROGRAMME_PORT_PROVIDER: Provider = {
  provide: QuestReferralProgrammePort,
  useFactory: (
    pool: Pool | null | undefined,
    programmeModel?: Model<ReferralProgramme>,
  ): QuestReferralProgrammePort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      if (!programmeModel) {
        throw new Error(
          'ReferralProgramme model is required when DATA_STORE is mongo.',
        );
      }
      return new MongoQuestReferralProgrammeAdapter(programmeModel);
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresQuestReferralProgrammeAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(ReferralProgramme.name), optional: true },
  ],
};
