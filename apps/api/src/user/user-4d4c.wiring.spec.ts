import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type FactoryProvider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';

import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  MongoReferralReconcileAdapter,
  REFERRAL_RECONCILE_PORT_PROVIDER,
} from './referral-reconcile.mongo.adapter';
import { ReferralReconcilePort } from './referral-reconcile.port';
import { ReferralReconcileService } from './referral-reconcile.service';
import {
  MongoUserServiceAuxAdapter,
  USER_SERVICE_AUX_PORT_PROVIDER,
} from './user-service-aux.mongo.adapter';
import { UserServiceAuxPort } from './user-service-aux.port';
import { UserModule } from './user.module';
import { UserService } from './user.service';

describe('Wave 4D-4c DI and port wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) {
      delete process.env.DATA_STORE;
    } else {
      process.env.DATA_STORE = originalDataStore;
    }
    if (originalPostgresUrl === undefined) {
      delete process.env.POSTGRES_URL;
    } else {
      process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });

  it('UserModule registers REFERRAL_RECONCILE_PORT_PROVIDER and USER_SERVICE_AUX_PORT_PROVIDER', () => {
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      UserModule,
    ) ?? []) as unknown[];

    expect(providers).toContain(REFERRAL_RECONCILE_PORT_PROVIDER);
    expect(providers).toContain(USER_SERVICE_AUX_PORT_PROVIDER);
  });

  it('ReferralReconcileService and UserService contain zero @InjectModel, @InjectConnection, .save(, or 11000', () => {
    for (const file of ['referral-reconcile.service.ts', 'user.service.ts']) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      expect(source).not.toMatch(/@InjectModel\b/);
      expect(source).not.toMatch(/@InjectConnection\b/);
      expect(source).not.toContain('.save(');
      expect(source).not.toContain('11000');
    }
  });

  it('REFERRAL_RECONCILE_PORT_PROVIDER resolves Mongo adapter when DATA_STORE is mongo and fails closed on POSTGRES_POOL_MISSING_MESSAGE when postgres pool is missing', async () => {
    const provider = REFERRAL_RECONCILE_PORT_PROVIDER as FactoryProvider;
    expect(provider.provide).toBe(ReferralReconcilePort);

    delete process.env.DATA_STORE;
    const mongoAdapter = await provider.useFactory(null);
    expect(mongoAdapter).toBeInstanceOf(MongoReferralReconcileAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';
    await expect(provider.useFactory(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });

  it('USER_SERVICE_AUX_PORT_PROVIDER resolves Mongo adapter when DATA_STORE is mongo and fails closed on POSTGRES_POOL_MISSING_MESSAGE when postgres pool is missing', async () => {
    const provider = USER_SERVICE_AUX_PORT_PROVIDER as FactoryProvider;
    expect(provider.provide).toBe(UserServiceAuxPort);

    delete process.env.DATA_STORE;
    const mongoAdapter = await provider.useFactory(null);
    expect(mongoAdapter).toBeInstanceOf(MongoUserServiceAuxAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';
    await expect(provider.useFactory(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });

  it('ReferralReconcileService and UserService delegate to their injected ports', () => {
    const reconcilePort = {
      isReady: () => true,
    } as unknown as ReferralReconcilePort;
    const reconcileService = new ReferralReconcileService(reconcilePort);
    expect(typeof reconcileService.mode()).toBe('string');

    const auxPort = {
      resolveReferrerCard: jest.fn().mockResolvedValue(null),
    } as unknown as UserServiceAuxPort;
    const userService = new UserService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      null,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      auxPort,
    );
    return expect(userService.getReferrerCard('ABC123')).resolves.toBeNull();
  });
});
