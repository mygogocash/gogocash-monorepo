import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { GoGoPassBillingMemberDataPort } from './gogopass-billing-member-data.port';
import { MongoGoGoPassBillingMemberDataAdapter } from './gogopass-billing-member-data.mongo.adapter';
import { PostgresGoGoPassBillingMemberDataAdapter } from './gogopass-billing-member-data.postgres.adapter';
import { GoGoPassBillingMemberDataService } from './gogopass-billing-member-data.service';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from './schemas/gogopass-billing-ledger.schema';

/**
 * #4069: the member reads of the GoGoPass billing ledger (the admin member
 * page and the member's PDPA export), without the webhook or the writer.
 * AdminModule and PdpaModule import it. It imports nothing but its two
 * schemas, so it adds no cycle. Same shape as DailyCheckinDataModule. The
 * reader's port is provided here and not exported (#6404 Part 1b).
 */
@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: GoGoPassBillingEvent.name, schema: GoGoPassBillingEventSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  providers: [
    GoGoPassBillingMemberDataService,
    ...createStorePortProvider(
      GoGoPassBillingMemberDataPort,
      MongoGoGoPassBillingMemberDataAdapter,
      (pool) => new PostgresGoGoPassBillingMemberDataAdapter(pool),
    ),
  ],
  exports: [GoGoPassBillingMemberDataService],
})
export class GoGoPassBillingLedgerDataModule {}
