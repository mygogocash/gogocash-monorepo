import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { REAUTH_PROOF_PORT_PROVIDER } from './reauth-proof.mongo.adapter';
import { ReauthProofPort } from './reauth-proof.port';
import { ReauthProof, ReauthProofSchema } from './schemas/reauth-proof.schema';

/**
 * #6399 Part 5: the re-authentication proof port, provided once and GLOBAL.
 * `AuthModule` and the founder-locked `WithdrawModule` both list
 * `ReauthProofService`, and a global module gives both the port with no
 * change to `WithdrawModule`, as the admin guard's global accounts module
 * does for the admin guard (#6402 Part 15). `AppModule` imports it once. It exports only
 * the port; the proof model it registers stays inside the adapter.
 */
@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ReauthProof.name, schema: ReauthProofSchema },
    ]),
  ],
  providers: [REAUTH_PROOF_PORT_PROVIDER],
  exports: [ReauthProofPort],
})
export class ReauthProofDataModule {}
