jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { MODULE_METADATA } from '@nestjs/common/constants';

import { MongoQuestReferralProgrammeAdapter } from './quest-referral-programme.mongo.adapter';
import { QuestTaskEngineModule } from './quest-task-engine.module';
import { REFERRAL_V2_START_LINE_PROVIDER } from './referral-v2';

type FactoryProvider = {
  provide?: unknown;
  useFactory?: (...deps: unknown[]) => () => Promise<Date | null>;
};

/*
 * #2586 — QuestTaskProgressService injects the start line @Optional(). A
 * missing provider fails SILENTLY: every friend stays on the old rules while
 * REFERRAL_V2_ENABLED reads on. So the registration is asserted, and so is
 * what it reads.
 */
describe('QuestTaskEngineModule referral v2 start line wiring (#2586)', () => {
  const provider = () =>
    (
      Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        QuestTaskEngineModule,
      ) as FactoryProvider[]
    ).find((entry) => entry?.provide === REFERRAL_V2_START_LINE_PROVIDER);

  it('registers the start line provider for the award path', () => {
    expect(provider()?.useFactory).toEqual(expect.any(Function));
  });

  it('reads the line drawn on the programme singleton', async () => {
    const drawnAt = new Date('2026-10-01T03:00:00.000Z');
    const read = provider()!.useFactory!(
      new MongoQuestReferralProgrammeAdapter({
        findOne: () => ({
          lean: async () => ({ referral_v2_started_at: drawnAt }),
        }),
      } as never),
    );

    await expect(read()).resolves.toEqual(drawnAt);
  });

  it('reads no line from an empty collection', async () => {
    const read = provider()!.useFactory!(
      new MongoQuestReferralProgrammeAdapter({
        findOne: () => ({ lean: async () => null }),
      } as never),
    );

    await expect(read()).resolves.toBeNull();
  });
});
