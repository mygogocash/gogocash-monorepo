import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { AnalyticsService } from './analytics.service';
import { ErasedMemberRegistry } from './erased-member-registry';
import { PERSON_PROFILE_SYNC_PORT_PROVIDER } from './person-profile-sync.mongo.adapter';
import { PersonProfileSyncService } from './person-profile-sync.service';
import { MongoPosthogPersonDeletionAdapter } from './posthog-person-deletion.mongo.adapter';
import { PosthogPersonDeletionPort } from './posthog-person-deletion.port';
import { PostgresPosthogPersonDeletionAdapter } from './posthog-person-deletion.postgres.adapter';
import { PosthogPersonDeletionService } from './posthog-person-deletion.service';
import {
  PosthogPersonDeletion,
  PosthogPersonDeletionSchema,
} from './schemas/posthog-person-deletion.schema';
import { MongoAnalyticsOutboxAdapter } from './analytics-outbox.mongo.adapter';
import { AnalyticsOutboxPort } from './analytics-outbox.port';
import { PostgresAnalyticsOutboxAdapter } from './analytics-outbox.postgres.adapter';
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
    DataAccessModule,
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
    ...createStorePortProvider(
      PosthogPersonDeletionPort,
      MongoPosthogPersonDeletionAdapter,
      (pool) => new PostgresPosthogPersonDeletionAdapter(pool),
    ),
    AnalyticsOutboxService,
    ...createStorePortProvider(
      AnalyticsOutboxPort,
      MongoAnalyticsOutboxAdapter,
      (pool) => new PostgresAnalyticsOutboxAdapter(pool),
    ),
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
