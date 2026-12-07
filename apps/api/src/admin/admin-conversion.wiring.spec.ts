import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import {
  ADMIN_CONVERSION_PORT_PROVIDER,
  MongoAdminConversionAdapter,
} from './admin-conversion.mongo.adapter';
import { AdminConversionPort } from './admin-conversion.port';
import { AdminModule } from './admin.module';
import { FakeAdminConversionStore } from './testing/fake-admin-conversion-models';

/**
 * #6405 Part 32b: AdminModule provides the admin conversion port on
 * MongoDB. Nothing injects it until Part 33a moves the conversion list and
 * export reads of `AdminService` onto it, and CI boots no Nest app against
 * a database, so the wiring is pinned here: the provider entry, the model
 * the adapter injects, and a port resolved with that model in its place
 * (a crossed `@InjectModel` hands the adapter another model and fails the
 * resolve or the read).
 */
describe('AdminConversionPort wiring (#6405 Part 32b)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in AdminModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      ADMIN_CONVERSION_PORT_PROVIDER,
    );
    expect(ADMIN_CONVERSION_PORT_PROVIDER).toEqual({
      provide: AdminConversionPort,
      useClass: MongoAdminConversionAdapter,
    });
  });

  it('registers the Conversion model the adapter injects, built on ConversionSchema', () => {
    type ModelProvider = {
      provide?: unknown;
      useFactory?: (connection: unknown) => unknown;
    };
    const providers = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: ModelProvider[] })?.providers ?? [],
    );
    const conversionProviders = providers.filter(
      (provider) => provider.provide === getModelToken(Conversion.name),
    );
    expect(conversionProviders.length).toBeGreaterThan(0);
    // Build each one on a stand-in connection that records what it is asked
    // for: a crossed schema (say OfferSchema under Conversion.name) fails here.
    for (const provider of conversionProviders) {
      const built = provider.useFactory?.({
        models: {},
        model: (modelName: string, schema: unknown) => ({ modelName, schema }),
      }) as { modelName: string; schema: unknown };
      expect(built.modelName).toBe(Conversion.name);
      // Compared by identity through a label: a schema diff runs to a
      // million lines.
      expect(
        built.schema === ConversionSchema
          ? 'ConversionSchema'
          : 'another schema',
      ).toBe('ConversionSchema');
    }
  });

  it('resolves the port with the Conversion model in its place', async () => {
    const store = FakeAdminConversionStore.working();
    store.insert('conversions', [{ conversion_id: 640_532_001, market: 'VN' }]);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_CONVERSION_PORT_PROVIDER,
        {
          provide: getModelToken(Conversion.name),
          useValue: store.conversionModel,
        },
      ],
    }).compile();

    const port = moduleRef.get(AdminConversionPort);
    expect(port).toBeInstanceOf(MongoAdminConversionAdapter);
    await expect(port.storedInvolveMarket(640_532_001)).resolves.toEqual({
      market: 'VN',
    });
    expect(store.calls.map((call) => `${call.model}.${call.method}`)).toEqual([
      'Conversion.findOne',
    ]);
  });
});
