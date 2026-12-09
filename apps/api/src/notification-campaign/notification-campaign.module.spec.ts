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
import { AdminEmailRosterPort } from './admin-email-roster.port';
import { MongoAdminEmailRosterAdapter } from './admin-email-roster.mongo.adapter';
import { PostgresAdminEmailRosterAdapter } from './admin-email-roster.postgres.adapter';
import { CampaignInboxCursorPort } from './campaign-inbox-cursor.port';
import { MongoCampaignInboxCursorAdapter } from './campaign-inbox-cursor.mongo.adapter';
import { PostgresCampaignInboxCursorAdapter } from './campaign-inbox-cursor.postgres.adapter';
import { CampaignInboxDataModule } from './campaign-inbox-data.module';
import { CampaignInboxItemPort } from './campaign-inbox-item.port';
import { MongoCampaignInboxItemAdapter } from './campaign-inbox-item.mongo.adapter';
import { PostgresCampaignInboxItemAdapter } from './campaign-inbox-item.postgres.adapter';
import { CampaignMemberReadPort } from './campaign-member-read.port';
import { MongoCampaignMemberReadAdapter } from './campaign-member-read.mongo.adapter';
import { PostgresCampaignMemberReadAdapter } from './campaign-member-read.postgres.adapter';
import { CampaignOutboxPort } from './campaign-outbox.port';
import { MongoCampaignOutboxAdapter } from './campaign-outbox.mongo.adapter';
import { PostgresCampaignOutboxAdapter } from './campaign-outbox.postgres.adapter';
import { CampaignRecipientPort } from './campaign-recipient.port';
import { MongoCampaignRecipientAdapter } from './campaign-recipient.mongo.adapter';
import { PostgresCampaignRecipientAdapter } from './campaign-recipient.postgres.adapter';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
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
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      NotificationCampaignModule,
    ) as unknown[];
    expect(providers).toContain(MongoCampaignOutboxAdapter);
    expect(
      providers.some(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          (entry as { provide?: unknown }).provide === CampaignOutboxPort,
      ),
    ).toBe(true);
  });

  // #6400 Part 17: the outbox consumer and NotificationCampaignService inject
  // the recipient port, so the module must provide it.
  it('provides the campaign recipient port to the outbox consumer and the campaign service', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      NotificationCampaignModule,
    ) as unknown[];
    expect(providers).toContain(MongoCampaignRecipientAdapter);
    expect(
      providers.some(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          (entry as { provide?: unknown }).provide === CampaignRecipientPort,
      ),
    ).toBe(true);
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

  it.each([
    [
      'NotificationCampaignPort',
      NotificationCampaignModule,
      NotificationCampaignPort,
      MongoNotificationCampaignAdapter,
      PostgresNotificationCampaignAdapter,
    ],
    [
      'CampaignInboxItemPort',
      NotificationCampaignModule,
      CampaignInboxItemPort,
      MongoCampaignInboxItemAdapter,
      PostgresCampaignInboxItemAdapter,
    ],
    [
      'CampaignInboxCursorPort',
      NotificationCampaignModule,
      CampaignInboxCursorPort,
      MongoCampaignInboxCursorAdapter,
      PostgresCampaignInboxCursorAdapter,
    ],
    [
      'CampaignOutboxPort',
      NotificationCampaignModule,
      CampaignOutboxPort,
      MongoCampaignOutboxAdapter,
      PostgresCampaignOutboxAdapter,
    ],
    [
      'CampaignRecipientPort',
      NotificationCampaignModule,
      CampaignRecipientPort,
      MongoCampaignRecipientAdapter,
      PostgresCampaignRecipientAdapter,
    ],
    [
      'CampaignMemberReadPort',
      NotificationCampaignModule,
      CampaignMemberReadPort,
      MongoCampaignMemberReadAdapter,
      PostgresCampaignMemberReadAdapter,
    ],
    [
      'AdminEmailRosterPort',
      NotificationCampaignModule,
      AdminEmailRosterPort,
      MongoAdminEmailRosterAdapter,
      PostgresAdminEmailRosterAdapter,
    ],
    [
      'CampaignInboxItemPort (CampaignInboxDataModule)',
      CampaignInboxDataModule,
      CampaignInboxItemPort,
      MongoCampaignInboxItemAdapter,
      PostgresCampaignInboxItemAdapter,
    ],
    [
      'CampaignInboxCursorPort (CampaignInboxDataModule)',
      CampaignInboxDataModule,
      CampaignInboxCursorPort,
      MongoCampaignInboxCursorAdapter,
      PostgresCampaignInboxCursorAdapter,
    ],
    [
      'NotificationCampaignPort (CampaignInboxDataModule)',
      CampaignInboxDataModule,
      NotificationCampaignPort,
      MongoNotificationCampaignAdapter,
      PostgresNotificationCampaignAdapter,
    ],
  ])(
    'wires %s via createStorePortProvider for Mongo, Postgres, and fail-closed missing pool',
    (_label, moduleClass, portToken, mongoClass, postgresClass) => {
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        moduleClass,
      ) as unknown[];
      expect(providers).toContain(mongoClass);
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
          entry.provide === portToken &&
          'useFactory' in entry,
      );
      expect(portProvider).toBeDefined();
      const mongoStub = {};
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
        ).toBeInstanceOf(postgresClass);
        expect(() => portProvider?.useFactory(null, mongoStub)).toThrow(
          POSTGRES_POOL_MISSING_MESSAGE,
        );
      } finally {
        if (prevStore === undefined) delete process.env.DATA_STORE;
        else process.env.DATA_STORE = prevStore;
        if (prevUrl === undefined) delete process.env.POSTGRES_URL;
        else process.env.POSTGRES_URL = prevUrl;
      }
    },
  );

  it('imports DataAccessModule in CampaignInboxDataModule for POSTGRES_POOL', () => {
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        CampaignInboxDataModule,
      ) as unknown[]) ?? [];
    expect(imports).toContain(DataAccessModule);
  });
});
