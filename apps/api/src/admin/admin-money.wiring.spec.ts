import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  ADMIN_MONEY_PORT_PROVIDER,
  MongoAdminMoneyAdapter,
} from './admin-money.mongo.adapter';
import { AdminMoneyPort } from './admin-money.port';
import { AdminModule } from './admin.module';
import { FakeAdminMoneyStore } from './testing/fake-admin-money-models';

/**
 * #6405 Part 32: AdminModule provides the admin money port on MongoDB.
 * Nothing injects it until Part 33 moves the money half of `AdminService`
 * onto it, and CI boots no Nest app against a database, so the wiring is
 * pinned here. Each model token gets its own stand-in, which logs its own
 * model's name, so a crossed `@InjectModel` sends a call to another model
 * and fails here. The terms history model stays optional, as it is on the
 * service.
 */
describe('AdminMoneyPort wiring (#6405 Part 32)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in AdminModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      ADMIN_MONEY_PORT_PROVIDER,
    );
    expect(ADMIN_MONEY_PORT_PROVIDER).toEqual({
      provide: AdminMoneyPort,
      useClass: MongoAdminMoneyAdapter,
    });
  });

  it('registers the two models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(FeeRate.name));
    expect(tokens).toContain(getModelToken(BrandTermsVersion.name));
  });

  it('resolves the port with each model in its place, the terms history optional', async () => {
    const store = FakeAdminMoneyStore.working();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_MONEY_PORT_PROVIDER,
        { provide: getModelToken(FeeRate.name), useValue: store.feeRateModel },
        {
          provide: getModelToken(BrandTermsVersion.name),
          useValue: store.termsModel,
        },
      ],
    }).compile();

    const port = moduleRef.get(AdminMoneyPort);
    expect(port).toBeInstanceOf(MongoAdminMoneyAdapter);
    await expect(port.listFeeRates()).resolves.toEqual([]);
    expect(store.calls.map((call) => `${call.model}.${call.method}`)).toEqual([
      'FeeRate.find',
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoAdminMoneyAdapter),
    ).toEqual([1]);
  });
});
