import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';

import {
  QuestReferralProgrammePort,
  type QuestReferralProgrammeRow,
} from './quest-referral-programme.port';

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
  useClass: MongoQuestReferralProgrammeAdapter,
};
