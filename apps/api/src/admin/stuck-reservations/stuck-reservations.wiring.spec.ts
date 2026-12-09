import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminModule } from 'src/admin/admin.module';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';

import { StuckReservationAdminService } from './stuck-reservation-admin.service';
import {
  MongoStuckReservationsAdapter,
  STUCK_RESERVATIONS_PORT_PROVIDER,
} from './stuck-reservations.mongo.adapter';
import { StuckReservationsPort } from './stuck-reservations.port';
import { PostgresStuckReservationsAdapter } from './stuck-reservations.postgres.adapter';

/**
 * #6402 Part 32: the stuck-reservations port is wired as production wires
 * it. `AdminModule` lists the service, the port provider and the transaction
 * port; the service takes `(port, adminActivity, transactions)`, none of them
 * optional, so a module without a provider fails to boot, and it no longer
 * injects the Deeplink model. The adapter gets the Deeplink model by its own
 * token.
 */
const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

describe("the stuck-reservations port's wiring (#6402 Part 32)", () => {
  it('lists the service, the port provider and the transaction port in AdminModule', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(StuckReservationAdminService);
    expect(providers).toContain(STUCK_RESERVATIONS_PORT_PROVIDER);
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(STUCK_RESERVATIONS_PORT_PROVIDER.provide).toBe(
      StuckReservationsPort,
    );

    const savedDataStore = process.env.DATA_STORE;
    const savedPostgresUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/db?sslmode=require';
      const pgModule = await Test.createTestingModule({
        providers: [
          STUCK_RESERVATIONS_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(pgModule.get(StuckReservationsPort)).toBeInstanceOf(
        PostgresStuckReservationsAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            STUCK_RESERVATIONS_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (savedDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedDataStore;
      if (savedPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedPostgresUrl;
    }
  });

  it('gives the service the port, the activity service and the transaction port, none optional, and no model', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', StuckReservationAdminService),
    ).toEqual([StuckReservationsPort, AdminActivityService, TransactionPort]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, StuckReservationAdminService),
    ).toBeUndefined();
    expect(declaredOf(StuckReservationAdminService)).toEqual([]);
  });

  it('injects the Deeplink model into the adapter by its own token', () => {
    expect(declaredOf(MongoStuckReservationsAdapter)).toEqual([
      { index: 0, param: getModelToken(Deeplink.name) },
    ]);
  });
});
