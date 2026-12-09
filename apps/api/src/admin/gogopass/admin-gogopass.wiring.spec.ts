import {
  MODULE_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import type { Pool } from 'pg';

import { AdminModule } from 'src/admin/admin.module';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Point } from 'src/point/schemas/point.schema';
import { UserDataModule } from 'src/user/user-data.module';
import { UserReadPort } from 'src/user/user-read.port';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { Membership } from '../membership/schemas/membership.schema';
import { AdminGoGoPassController } from './admin-gogopass.controller';
import {
  ADMIN_GOGOPASS_PORT_PROVIDER,
  MongoAdminGoGoPassAdapter,
} from './admin-gogopass.mongo.adapter';
import { AdminGoGoPassPort } from './admin-gogopass.port';
import { PostgresAdminGoGoPassAdapter } from './admin-gogopass.postgres.adapter';
import { AdminGoGoPassService } from './admin-gogopass.service';

/**
 * #6402 Part 9b: how the GoGoPass reads are wired. The folder has no module of
 * its own: `AdminModule` lists the controller, the service and the port's
 * provider, and registers the models the adapter injects. A missing provider
 * stops the boot, and a crossed `@InjectModel` token would read the wrong
 * collection on a connection that shares one database; each names its cause
 * here.
 */
const metadataOf = (key: string, target: unknown): unknown[] =>
  (Reflect.getMetadata(key, target as object) as unknown[] | undefined) ?? [];

const featureModelTokens = (): unknown[] =>
  metadataOf(MODULE_METADATA.IMPORTS, AdminModule).flatMap((imported) =>
    (
      (imported as { providers?: Array<{ provide?: unknown }> }).providers ?? []
    ).map((provider) => provider.provide),
  );

const ADAPTER_MODELS = [
  Membership.name,
  GoGoPassBenefitRedemption.name,
  Point.name,
];

describe('admin GoGoPass wiring (#6402 Part 9b)', () => {
  it('AdminModule lists the controller, the service and the port provider, imports the user read port, and registers every model the adapter injects', () => {
    expect(metadataOf(MODULE_METADATA.CONTROLLERS, AdminModule)).toContain(
      AdminGoGoPassController,
    );
    const providers = metadataOf(MODULE_METADATA.PROVIDERS, AdminModule);
    expect(providers).toContain(AdminGoGoPassService);
    expect(providers).toContain(ADMIN_GOGOPASS_PORT_PROVIDER);
    expect(metadataOf(MODULE_METADATA.IMPORTS, AdminModule)).toContain(
      DataAccessModule,
    );
    expect(metadataOf(MODULE_METADATA.IMPORTS, AdminModule)).toContain(
      UserDataModule,
    );
    for (const name of ADAPTER_MODELS) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });

  it('the service takes the port and the user read port by type, and injects nothing by token', () => {
    expect(metadataOf(PARAMTYPES_METADATA, AdminGoGoPassService)).toEqual([
      AdminGoGoPassPort,
      UserReadPort,
    ]);
    expect(
      metadataOf(SELF_DECLARED_DEPS_METADATA, AdminGoGoPassService),
    ).toEqual([]);
  });

  it('the provider wires AdminGoGoPassPort to switch between Mongo and Postgres', () => {
    expect(ADMIN_GOGOPASS_PORT_PROVIDER).toStrictEqual({
      provide: AdminGoGoPassPort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        ...ADAPTER_MODELS.map((name) => getModelToken(name)),
      ],
    });
  });

  it('switches AdminGoGoPassPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildPort = (poolValue?: Pool | null) =>
      Test.createTestingModule({
        providers: [
          ADMIN_GOGOPASS_PORT_PROVIDER,
          ...(poolValue === undefined
            ? []
            : [{ provide: POSTGRES_POOL, useValue: poolValue }]),
          ...ADAPTER_MODELS.map((name) => ({
            provide: getModelToken(name),
            useValue: {},
          })),
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await buildPort(null);
      expect(mongoRef.get(AdminGoGoPassPort)).toBeInstanceOf(
        MongoAdminGoGoPassAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      const pgRef = await buildPort(fakePool);
      expect(pgRef.get(AdminGoGoPassPort)).toBeInstanceOf(
        PostgresAdminGoGoPassAdapter,
      );

      await expect(buildPort(undefined)).rejects.toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
      await expect(buildPort(null)).rejects.toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });

  it('the adapter injects the Membership, waiver and point models, each into its own parameter', () => {
    const injected = metadataOf(
      SELF_DECLARED_DEPS_METADATA,
      MongoAdminGoGoPassAdapter,
    ) as Array<{ index: number; param: unknown }>;
    expect(
      [...injected].sort((a, b) => a.index - b.index).map((dep) => dep.param),
    ).toEqual(ADAPTER_MODELS.map((name) => getModelToken(name)));
  });

  it('a module built from the provider reads each collection through its own model', async () => {
    // A distinct stand-in per model: each refuses every read with its own name.
    const standIn = (name: string) => {
      const refuse = () => {
        throw new Error(`read on ${name}`);
      };
      return { aggregate: refuse, findOne: refuse, find: refuse };
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_GOGOPASS_PORT_PROVIDER,
        ...ADAPTER_MODELS.map((name) => ({
          provide: getModelToken(name),
          useValue: standIn(name),
        })),
      ],
    }).compile();
    const port = moduleRef.get(AdminGoGoPassPort);
    expect(port).toBeInstanceOf(MongoAdminGoGoPassAdapter);

    const id = '9b0d00000000000000000001';
    await expect(port.listMembers('all', 'production')).rejects.toThrow(
      'read on Membership',
    );
    await expect(
      port.pageMembers({
        countrySet: 'all',
        environment: 'production',
        search: '',
        page: 1,
        limit: 20,
      }),
    ).rejects.toThrow('read on Membership');
    await expect(port.findMembership(id, 'production')).rejects.toThrow(
      'read on Membership',
    );
    await expect(
      port.waiverRedemptions([{ user_id: id, period_start: new Date(0) }]),
    ).rejects.toThrow('read on GoGoPassBenefitRedemption');
    await expect(port.bonusPoints([id])).rejects.toThrow('read on Point');
  });
});
