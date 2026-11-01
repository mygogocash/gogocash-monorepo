import { MODULE_METADATA } from '@nestjs/common/constants';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';

import { ReauthProofService } from 'src/auth/reauth-proof.service';
import { ReauthProof } from 'src/auth/schemas/reauth-proof.schema';
import { WithdrawModule } from './withdraw.module';

describe('WithdrawModule (#4661)', () => {
  it('#4661: provides ReauthProofService and its model, so the manual route can spend a payout_wallet proof', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, WithdrawModule) as
        unknown[] | undefined) ?? [];
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, WithdrawModule) as
        | Array<{ module?: unknown; providers?: Array<{ provide?: unknown }> }>
        | undefined) ?? [];
    const modelTokens = imports
      .filter((entry) => entry?.module === MongooseModule)
      .flatMap((entry) =>
        (entry.providers ?? []).map((provider) => provider?.provide),
      );

    expect(providers).toContain(ReauthProofService);
    expect(modelTokens).toContain(getModelToken(ReauthProof.name));
  });
});
