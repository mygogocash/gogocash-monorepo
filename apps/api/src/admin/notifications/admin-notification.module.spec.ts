import 'reflect-metadata';
import {
  MODULE_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { loadStage1Inputs } from 'src/audit/stage-1-modules';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminModule } from '../admin.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { AdminNotificationModule } from './admin-notification.module';
import {
  ADMIN_NOTIFICATION_PORT_PROVIDER,
  MongoAdminNotificationAdapter,
} from './admin-notification.mongo.adapter';
import { AdminNotificationPort } from './admin-notification.port';
import { AdminNotificationService } from './admin-notification.service';
import { AdminNotificationRead } from './schemas/admin-notification-read.schema';
import { fakeAdminNotificationStores } from './testing/fake-admin-notification-store';

/**
 * #6402 Part 9: the wiring of the admin notification inbox. The service takes
 * only the port, the module provides the port with the MongoDB adapter, and
 * the adapter takes each of its seven models under that model's own token.
 * Every test that builds the adapter does it by hand, in its own order, so
 * only this spec sees a module that lost its provider or an adapter whose
 * tokens were crossed.
 */

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

/**
 * The tokens a class asks for in its constructor, in parameter order. Nest
 * lists them last parameter first, so the list is sorted by `index`.
 */
const injectedTokensOf = (cls: unknown): unknown[] =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
      index: number;
      param: unknown;
    }[]
  )
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((dep) => dep.param);

/** The model tokens the module's own `forFeature` registers. */
const featureModelTokens = (): unknown[] =>
  importsOf(AdminNotificationModule)
    .flatMap((imported) =>
      (
        (imported as { providers?: Array<{ provide?: unknown }> }).providers ??
        []
      ).map((provider) => provider.provide),
    )
    .filter((token) => typeof token === 'string' && token.endsWith('Model'));

/** The adapter's models, in its constructor's order. */
const ADAPTER_MODELS = [
  Withdraw.name,
  Offer.name,
  User.name,
  AdminNotificationRead.name,
  Deeplink.name,
  Conversion.name,
  MissionOrder.name,
];

describe('AdminNotificationModule wiring (#6402 Part 9)', () => {
  it('is mounted by AdminModule', () => {
    expect(importsOf(AdminModule)).toContain(AdminNotificationModule);
  });

  it('is listed behind the layer, so the injection lint refuses a model in any of its files but the adapter', () => {
    expect(loadStage1Inputs().behindTheLayer).toContain('admin/notifications');
  });

  it('provides the service, its guards, DataAccessModule, and the switching port provider', () => {
    expect(importsOf(AdminNotificationModule)).toContain(DataAccessModule);
    expect(providersOf(AdminNotificationModule)).toEqual(
      expect.arrayContaining([
        AdminNotificationService,
        AuthAdminGuard,
        RolesGuard,
        ADMIN_NOTIFICATION_PORT_PROVIDER,
      ]),
    );
    expect(ADMIN_NOTIFICATION_PORT_PROVIDER).toMatchObject({
      provide: AdminNotificationPort,
      useFactory: expect.any(Function),
    });
  });

  it('builds the service on the port alone, with no model', () => {
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, AdminNotificationService),
    ).toEqual([AdminNotificationPort]);
    expect(injectedTokensOf(AdminNotificationService)).toEqual([]);
  });

  it('injects each model into its own parameter of the adapter, and registers every one', () => {
    expect(injectedTokensOf(MongoAdminNotificationAdapter)).toEqual(
      ADAPTER_MODELS.map((name) => getModelToken(name)),
    );
    expect([...featureModelTokens()].sort()).toEqual(
      ADAPTER_MODELS.map((name) => getModelToken(name)).sort(),
    );
  });

  describe('resolved with a distinct stand-in for each model', () => {
    async function resolve() {
      const stores = fakeAdminNotificationStores();
      const moduleRef = await Test.createTestingModule({
        providers: [
          AdminNotificationService,
          ADMIN_NOTIFICATION_PORT_PROVIDER,
          ...ADAPTER_MODELS.map((name, at) => ({
            provide: getModelToken(name),
            useValue: stores.models[at],
          })),
        ],
      }).compile();
      return { moduleRef, stores };
    }

    it('gives the service the MongoDB adapter as its port', async () => {
      const { moduleRef } = await resolve();
      try {
        expect(moduleRef.get(AdminNotificationPort)).toBeInstanceOf(
          MongoAdminNotificationAdapter,
        );
        expect(moduleRef.get(AdminNotificationService)).toBeInstanceOf(
          AdminNotificationService,
        );
      } finally {
        await moduleRef.close();
      }
    });

    it.each([
      ['pendingWithdrawals', 'Withdraw'],
      ['pendingReviewOffers', 'Offer'],
      ['stuckReservations', 'affiliate_mint_reservations'],
      ['onHoldConversions', 'Conversion'],
      ['openMissingOrderClaims', 'MissionOrder'],
      ['memberNames', 'User'],
      ['readItemKeys', 'AdminNotificationRead'],
      ['markRead', 'AdminNotificationRead'],
    ] as const)(
      '%s reads or writes the %s store and no other',
      async (method, store) => {
        const { moduleRef, stores } = await resolve();
        try {
          const port = moduleRef.get(AdminNotificationPort);
          const calls: Record<typeof method, () => Promise<unknown>> = {
            pendingWithdrawals: () => port.pendingWithdrawals('all', 50),
            pendingReviewOffers: () => port.pendingReviewOffers('all', 50),
            stuckReservations: () => port.stuckReservations(50),
            onHoldConversions: () => port.onHoldConversions(50),
            openMissingOrderClaims: () => port.openMissingOrderClaims(50),
            memberNames: () => port.memberNames(['6402e5000000000000000001']),
            readItemKeys: () =>
              port.readItemKeys(['w:6402a1000000000000000001'], 'admin-1'),
            markRead: () =>
              port.markRead(
                ['w:6402a1000000000000000001'],
                'admin-1',
                new Date('2026-11-15T05:00:00.000Z'),
              ),
          };
          await calls[method]();
          expect(stores.calls.map((call) => call.model)).toEqual([store]);
        } finally {
          await moduleRef.close();
        }
      },
    );

    it("checks the read marks' indexes on the AdminNotificationRead collection", async () => {
      const { moduleRef, stores } = await resolve();
      try {
        await expect(
          moduleRef.get(AdminNotificationPort).ensureReadIndex(),
        ).resolves.toBe('ready');
        expect(stores.indexNames()).toEqual([
          '_id_',
          'uniq_admin_notification_read_item_admin',
        ]);
      } finally {
        await moduleRef.close();
      }
    });
  });
});
