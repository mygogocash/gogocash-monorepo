import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';

import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import { ReauthProofPort } from './reauth-proof.port';
import { PostgresReauthProofAdapter } from './reauth-proof.postgres.adapter';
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
    DataAccessModule,
    MongooseModule.forFeature([
      { name: ReauthProof.name, schema: ReauthProofSchema },
    ]),
  ],
  providers: [
    ...createStorePortProvider(
      ReauthProofPort,
      MongoReauthProofAdapter,
      (pool) => new PostgresReauthProofAdapter(pool),
    ),
  ],
  exports: [ReauthProofPort],
})
export class ReauthProofDataModule {}
