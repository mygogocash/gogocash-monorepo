import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DailyCheckinMemberDataService } from './daily-checkin-member-data.service';
import {
  DailyCheckin,
  DailyCheckinSchema,
} from './schemas/daily-checkin.schema';

/**
 * PDPA access to the member's Daily Rewards check-ins (export + erasure),
 * without the Daily Rewards routes. UserModule and PdpaModule import it; it
 * imports nothing but its own schema, so it adds no cycle. Same shape as
 * SavedItemsDataModule (v2 imports the whole DailyCheckinModule instead).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: DailyCheckin.name, schema: DailyCheckinSchema },
    ]),
  ],
  providers: [DailyCheckinMemberDataService],
  exports: [DailyCheckinMemberDataService],
})
export class DailyCheckinDataModule {}
