jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { ReferralClaim } from 'src/user/schemas/referral-claim.schema';

import { QuestTaskEngineModule } from './quest-task-engine.module';

/*
 * #2819 C2 — QuestTaskProgressService injects the ReferralClaim model
 * @Optional() to refuse quest points for a friend credited on the inviter's
 * word alone. Optional means a missing registration fails SILENTLY: the check
 * is skipped and those credits pay again. So the registration is asserted.
 */
describe('QuestTaskEngineModule referral claim wiring (#2819 C2)', () => {
  it('registers the ReferralClaim model for the award path', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      QuestTaskEngineModule,
    ) as Array<{ providers?: Array<{ provide?: unknown }> }>;

    const tokens = imports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );

    expect(tokens).toContain(getModelToken(ReferralClaim.name));
  });
});
