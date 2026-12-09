import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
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
 * #6405 Parts 32b and 32c: AdminModule provides the admin conversion port
 * on MongoDB. Nothing injects it until Part 33a moves the conversion reads
 * of `AdminService` onto it, and CI boots no Nest app against a database,
 * so the wiring is pinned here: the provider entry, the three models the
 * adapter injects (Conversion, User and Offer), and a port resolved with
 * each model in its place (a crossed `@InjectModel` hands the adapter
 * another model and fails the resolve or the read).
 */
describe('AdminConversionPort wiring (#6405 Parts 32b and 32c)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the factory port provider in AdminModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      ADMIN_CONVERSION_PORT_PROVIDER,
    );
    expect(ADMIN_CONVERSION_PORT_PROVIDER).toEqual({
      provide: AdminConversionPort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        { token: getModelToken(Conversion.name), optional: true },
        { token: getModelToken(User.name), optional: true },
        { token: getModelToken(Offer.name), optional: true },
      ],
    });
  });

  it.each([
    [Conversion.name, ConversionSchema, 'ConversionSchema'],
    [User.name, UserSchema, 'UserSchema'],
    [Offer.name, OfferSchema, 'OfferSchema'],
  ])(
    'registers the %s model the adapter injects, built on %s',
    (modelName, schema, schemaName) => {
      type ModelProvider = {
        provide?: unknown;
        useFactory?: (connection: unknown) => unknown;
      };
      const providers = metadata(MODULE_METADATA.IMPORTS).flatMap(
        (imported) =>
          (imported as { providers?: ModelProvider[] })?.providers ?? [],
      );
      const modelProviders = providers.filter(
        (provider) => provider.provide === getModelToken(modelName),
      );
      expect(modelProviders.length).toBeGreaterThan(0);
      // Build each one on a stand-in connection that records what it is asked
      // for: a crossed schema (say OfferSchema under Conversion.name) fails here.
      for (const provider of modelProviders) {
        const built = provider.useFactory?.({
          models: {},
          model: (name: string, given: unknown) => ({
            modelName: name,
            schema: given,
          }),
        }) as { modelName: string; schema: unknown };
        expect(built.modelName).toBe(modelName);
        // Compared by identity through a label: a schema diff runs to a
        // million lines.
        expect(built.schema === schema ? schemaName : 'another schema').toBe(
          schemaName,
        );
      }
    },
  );

  it('resolves the port with each of its three models in its place', async () => {
    const store = FakeAdminConversionStore.working();
    store.insert('conversions', [{ conversion_id: 640_532_001, market: 'VN' }]);
    store.insert('users', [
      {
        _id: new Types.ObjectId('6405ad000000000000000001'),
        id_firebase: 'synthetic-firebase-1',
        username: 'synthetic_member_1',
      },
    ]);
    store.insert('offers', [
      {
        _id: new Types.ObjectId('64053c000000000000000001'),
        offer_id: 7_101,
        source: 'involve',
        offer_name: 'Synthetic Offer 1',
      },
    ]);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_CONVERSION_PORT_PROVIDER,
        {
          provide: getModelToken(Conversion.name),
          useValue: store.conversionModel,
        },
        { provide: getModelToken(User.name), useValue: store.userModel },
        { provide: getModelToken(Offer.name), useValue: store.offerModel },
      ],
    }).compile();

    const port = moduleRef.get(AdminConversionPort);
    expect(port).toBeInstanceOf(MongoAdminConversionAdapter);
    await expect(port.storedInvolveMarket(640_532_001)).resolves.toEqual({
      market: 'VN',
    });
    await expect(
      port.findInvolveConversionMember(
        new Types.ObjectId('6405ad000000000000000001'),
      ),
    ).resolves.toEqual({
      _id: new Types.ObjectId('6405ad000000000000000001'),
      username: 'synthetic_member_1',
    });
    await expect(port.findInvolveOffer(7_101)).resolves.toEqual({
      _id: new Types.ObjectId('64053c000000000000000001'),
      offer_name: 'Synthetic Offer 1',
    });
    expect(store.calls.map((call) => `${call.model}.${call.method}`)).toEqual([
      'Conversion.findOne',
      'User.findById',
      'Offer.findOne',
    ]);
  });
});
