import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { AnalyticsService } from './analytics.service';
import { ErasedMemberRegistry } from './erased-member-registry';
import { PERSON_PROFILE_SYNC_PORT_PROVIDER } from './person-profile-sync.mongo.adapter';
import { PersonProfileSyncService } from './person-profile-sync.service';
import { POSTHOG_PERSON_DELETION_PORT_PROVIDER } from './posthog-person-deletion.mongo.adapter';
import { PosthogPersonDeletionService } from './posthog-person-deletion.service';
import {
  PosthogPersonDeletion,
  PosthogPersonDeletionSchema,
} from './schemas/posthog-person-deletion.schema';
import { ANALYTICS_OUTBOX_PORT_PROVIDER } from './analytics-outbox.mongo.adapter';
import { AnalyticsOutboxService } from './analytics-outbox.service';
import { AnalyticsOutboxConsumerService } from './analytics-outbox-consumer.service';
import { TelemetryShutdownService } from './telemetry-shutdown.service';
import {
  AnalyticsOutbox,
  AnalyticsOutboxSchema,
} from './schemas/analytics-outbox.schema';

@Global()
@Module({
  imports: [
    PdpaModule,
    MongooseModule.forFeature([
      { name: Conversion.name, schema: ConversionSchema },
      { name: PosthogPersonDeletion.name, schema: PosthogPersonDeletionSchema },
      { name: AnalyticsOutbox.name, schema: AnalyticsOutboxSchema },
    ]),
  ],
  providers: [
    ErasedMemberRegistry,
    AnalyticsService,
    PersonProfileSyncService,
    PERSON_PROFILE_SYNC_PORT_PROVIDER,
    PosthogPersonDeletionService,
    POSTHOG_PERSON_DELETION_PORT_PROVIDER,
    AnalyticsOutboxService,
    ANALYTICS_OUTBOX_PORT_PROVIDER,
    AnalyticsOutboxConsumerService,
    // Runs onApplicationShutdown (the LAST hook in app.close()) so the OTLP
    // exporters outlive every onModuleDestroy flush — see the service comment.
    TelemetryShutdownService,
  ],
  exports: [
    AnalyticsService,
    PosthogPersonDeletionService,
    AnalyticsOutboxService,
  ],
})
export class AnalyticsModule {}
