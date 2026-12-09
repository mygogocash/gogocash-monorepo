import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';

import { DailyCheckinMemberDataService } from './daily-checkin-member-data.service';
import { DAILY_CHECKIN_PORT_PROVIDER } from './daily-checkin.mongo.adapter';
import {
  DailyCheckinFence,
  DailyCheckinFenceSchema,
} from './schemas/daily-checkin-fence.schema';
import {
  DailyCheckin,
  DailyCheckinSchema,
} from './schemas/daily-checkin.schema';

/**
 * PDPA access to the member's Daily Rewards check-ins (export + erasure),
 * without the Daily Rewards routes. UserModule and PdpaModule import it; it
 * imports nothing but its own schema, so it adds no cycle, and reads the rows
 * through the check-in port (#6602). Same shape as
 * SavedItemsDataModule (v2 imports the whole DailyCheckinModule instead).
 */
@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: DailyCheckin.name, schema: DailyCheckinSchema },
      { name: DailyCheckinFence.name, schema: DailyCheckinFenceSchema },
    ]),
  ],
  providers: [DAILY_CHECKIN_PORT_PROVIDER, DailyCheckinMemberDataService],
  exports: [DailyCheckinMemberDataService],
})
export class DailyCheckinDataModule {}
