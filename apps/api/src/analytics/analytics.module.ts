import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { AnalyticsService } from './analytics.service';
import { PersonProfileSyncService } from './person-profile-sync.service';

@Global()
@Module({
  imports: [
    PdpaModule,
    MongooseModule.forFeature([
      { name: Conversion.name, schema: ConversionSchema },
    ]),
  ],
  providers: [AnalyticsService, PersonProfileSyncService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
