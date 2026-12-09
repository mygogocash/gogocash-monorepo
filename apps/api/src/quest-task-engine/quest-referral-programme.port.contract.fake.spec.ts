import { fakeQuestReferralProgrammeStore } from './quest-referral-programme.fake';
import { MongoQuestReferralProgrammeAdapter } from './quest-referral-programme.mongo.adapter';
import { describeQuestReferralProgrammePortContract } from './quest-referral-programme.port.contract';

describe('quest referral programme read on an in-memory collection', () => {
  const clean = fakeQuestReferralProgrammeStore();
  const broken = fakeQuestReferralProgrammeStore(true);

  afterAll(async () => {
    await clean.close();
    await broken.close();
  });

  describeQuestReferralProgrammePortContract('fake', () => ({
    reset: () => clean.reset(),
    seed: (rows) => clean.seed(rows),
    rows: () => clean.rows(),
    port: () => new MongoQuestReferralProgrammeAdapter(clean.model),
    brokenPort: () => new MongoQuestReferralProgrammeAdapter(broken.model),
  }));
});
