import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';

import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { NotificationSkipCount } from 'src/notification/schemas/notification-skip-count.schema';
import { OpsAlertDelivery } from 'src/ops-alert/schemas/ops-alert-delivery.schema';
import { AdminEmailCountsController } from './admin-email-counts.controller';
import { AdminEmailCountsService } from './admin-email-counts.service';
import { NOTIFICATION_DELIVERY_PORT_PROVIDER } from 'src/notification/notification-delivery.mongo.adapter';
import { NOTIFICATION_PREFERENCE_PORT_PROVIDER } from 'src/notification/notification-preference.mongo.adapter';
import { CAMPAIGN_OUTBOX_PORT_PROVIDER } from './campaign-outbox.mongo.adapter';
import { CAMPAIGN_RECIPIENT_PORT_PROVIDER } from './campaign-recipient.mongo.adapter';
import { MongoNotificationCampaignAdapter } from './notification-campaign.mongo.adapter';
import { NotificationCampaignModule } from './notification-campaign.module';
import { NotificationCampaignPort } from './notification-campaign.port';
import { PostgresNotificationCampaignAdapter } from './notification-campaign.postgres.adapter';

/**
 * Boot guard for the campaign drain's model dependencies.
 *
 * `CampaignOutboxConsumerService` reaches the notification delivery ledger
 * (where promotional push cap slots live) through the delivery port, whose
 * MongoDB adapter injects the model. If this module stopped registering the
 * model, Nest would fail bootstrap with UnknownDependenciesException, which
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

  // #5723 slice 2.3: the email counts read both delivery ledgers, so the ops
  // ledger's model must be registered here too, or bootstrap fails.
  it('wires the email counts: the ops ledger model, the controller and the service', () => {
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
    expect(modelTokens).toContain(getModelToken(OpsAlertDelivery.name));
    // #5813: the same counts read the skip counter, so its model is registered
    // here too, or bootstrap fails.
    expect(modelTokens).toContain(getModelToken(NotificationSkipCount.name));
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        NotificationCampaignModule,
      ),
    ).toContain(AdminEmailCountsController);
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        NotificationCampaignModule,
      ),
    ).toContain(AdminEmailCountsService);
  });

  // #6400 Part 15: the outbox consumer injects the port, so the module must
  // provide it, or bootstrap fails with UnknownDependenciesException.
  it('provides the campaign outbox port to the outbox consumer', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        NotificationCampaignModule,
      ),
    ).toContain(CAMPAIGN_OUTBOX_PORT_PROVIDER);
  });

  // #6400 Part 17: the outbox consumer and NotificationCampaignService inject
  // the recipient port, so the module must provide it.
  it('provides the campaign recipient port to the outbox consumer and the campaign service', () => {
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        NotificationCampaignModule,
      ),
    ).toContain(CAMPAIGN_RECIPIENT_PORT_PROVIDER);
  });

  // #6400 Part 18: the outbox consumer injects the delivery and preference
  // ports (the cap slots and the member-id reads). The module lists both
  // providers itself, the way it already lists the delivery port for the email
  // counts, and registers the two models the adapters inject, so bootstrap does
  // not fail with UnknownDependenciesException.
  it('provides the delivery and preference ports, and the models behind them, to the outbox consumer', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      NotificationCampaignModule,
    ) as unknown[];
    expect(providers).toContain(NOTIFICATION_DELIVERY_PORT_PROVIDER);
    expect(providers).toContain(NOTIFICATION_PREFERENCE_PORT_PROVIDER);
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
    expect(modelTokens).toContain(getModelToken(NotificationPreference.name));
  });

  it('wires NotificationCampaignPort via createStorePortProvider for Mongo and Postgres', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      NotificationCampaignModule,
    ) as unknown[];
    expect(providers).toContain(MongoNotificationCampaignAdapter);
    const portProvider = providers.find(
      (
        entry,
      ): entry is {
        provide: unknown;
        useFactory: (...args: unknown[]) => unknown;
      } =>
        typeof entry === 'object' &&
        entry !== null &&
        'provide' in entry &&
        entry.provide === NotificationCampaignPort &&
        'useFactory' in entry,
    );
    expect(portProvider).toBeDefined();
    const mongoStub = {} as MongoNotificationCampaignAdapter;
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      expect(portProvider?.useFactory(null, mongoStub)).toBe(mongoStub);
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      expect(
        portProvider?.useFactory({ query: jest.fn() }, mongoStub),
      ).toBeInstanceOf(PostgresNotificationCampaignAdapter);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });
});
