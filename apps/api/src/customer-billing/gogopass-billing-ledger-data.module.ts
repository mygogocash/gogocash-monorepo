import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { GoGoPassBillingMemberDataService } from './gogopass-billing-member-data.service';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from './schemas/gogopass-billing-ledger.schema';

/**
 * #4069: the member reads of the GoGoPass billing ledger (the admin member
 * page and the member's PDPA export), without the webhook or the writer.
 * AdminModule and PdpaModule import it. It imports nothing but its two
 * schemas, so it adds no cycle. Same shape as DailyCheckinDataModule.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: GoGoPassBillingEvent.name, schema: GoGoPassBillingEventSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  providers: [GoGoPassBillingMemberDataService],
  exports: [GoGoPassBillingMemberDataService],
})
export class GoGoPassBillingLedgerDataModule {}
