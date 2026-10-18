import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';

import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationCampaignModule } from './notification-campaign.module';

/**
 * Boot guard for the campaign drain's model dependencies.
 *
 * `CampaignOutboxConsumerService` injects the notification delivery ledger
 * (where promotional push cap slots live). If this module stopped registering
 * the model, Nest would fail bootstrap with UnknownDependenciesException, which
 * here means a failed Railway health check rather than a local error.
 */
describe('NotificationCampaignModule wiring', () => {
  it('registers the notification delivery model for the promotional push cap', () => {
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        NotificationCampaignModule,
      ) as unknown[]) ?? [];
    const modelTokens = imports
      .filter(
        (entry): entry is { module: unknown; providers?: unknown[] } =>
          !!entry &&
          typeof entry === 'object' &&
          (entry as { module?: unknown }).module === MongooseModule,
      )
      .flatMap((dynamic) => dynamic.providers ?? [])
      .map((provider) => (provider as { provide?: unknown }).provide);

    expect(modelTokens).toContain(getModelToken(NotificationDelivery.name));
  });
});
