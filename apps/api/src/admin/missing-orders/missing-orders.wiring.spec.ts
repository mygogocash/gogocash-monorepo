import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import {
  MongoTransactionAdapter,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminModule } from '../admin.module';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MissingOrderPartnerTracer } from './missing-order-partner-tracer.service';
import {
  MISSING_ORDERS_PORT_PROVIDER,
  MongoMissingOrdersAdapter,
} from './missing-orders.mongo.adapter';
import { MissingOrdersPort } from './missing-orders.port';
import { MissingOrdersService } from './missing-orders.service';
import {
  FakeMissingOrdersSession,
  fakeMissingOrdersStores,
} from './testing/fake-missing-orders-store';

/**
 * #6402 Part 33: the missing-orders port and the transaction port are wired as
 * production wires them. `AdminModule` lists both providers and imports the
 * data-access module; the service takes the two ports, required, and injects
 * no model; and the adapter gets the model of each of its own tokens: each
 * model token has its own stand-in, so a crossed `@InjectModel` sends a call
 * to the wrong stand-in and fails here.
 */
const VIETNAM_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const MEMBER = new Types.ObjectId('6402330000000000000000a1');
const CLAIM = new Types.ObjectId('6402330000000000000000c1');
const OFFER = new Types.ObjectId('6402330000000000000000b1');
const FILED = new Date('2026-10-01T05:00:00.000Z');

/** The module, wired; `tracked` stores a conversion of the claim's order. */
async function wired(tracked = true) {
  const stores = fakeMissingOrdersStores();
  const startSession = jest.fn(
    (stores.connection as { startSession: () => Promise<unknown> })
      .startSession,
  );
  const appendRequired = jest.fn().mockResolvedValue(undefined);
  const moduleRef = await Test.createTestingModule({
    providers: [
      MissingOrdersService,
      MISSING_ORDERS_PORT_PROVIDER,
      TRANSACTION_PORT_PROVIDER,
      { provide: getConnectionToken(), useValue: { startSession } },
      {
        provide: getModelToken(MissionOrder.name),
        useValue: stores.claimModel,
      },
      { provide: getModelToken(Offer.name), useValue: stores.offerModel },
      { provide: getModelToken(User.name), useValue: stores.userModel },
      {
        provide: getModelToken(Conversion.name),
        useValue: stores.conversionModel,
      },
      { provide: getModelToken(FeeRate.name), useValue: stores.feeRateModel },
      { provide: AdminActivityService, useValue: { appendRequired } },
    ],
  }).compile();
  stores.insert({
    members: [{ _id: MEMBER, market: 'VN', email: 'm@example.invalid' }],
    claims: [
      {
        _id: CLAIM,
        user_id: MEMBER,
        offer_id: OFFER,
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 6101,
          name: '',
        },
        order_id: 'ORD-100100',
        status: 'pending',
        notes: [],
        createdAt: FILED,
        updatedAt: FILED,
      },
    ],
    offers: [
      {
        _id: OFFER,
        offer_name: 'Alpha Affiliate',
        offer_name_display: 'Alpha',
        source: 'involve',
        offer_id: 6101,
      },
    ],
    conversions: tracked
      ? [
          {
            _id: new Types.ObjectId(),
            user_id: MEMBER,
            // A generic network reads the order from adv_sub2 (#3093).
            adv_sub2: 'ORD-100100',
            merchant_id: 1001,
            offer_name: 'Alpha Shop',
            conversion_id: 'CV-1',
            conversion_status: 'rejected',
            catalog_offer_id: 6101,
            catalog_offer_source: 'involve',
            datetime_conversion: FILED,
          },
        ]
      : [],
    feeRates: [{ _id: new Types.ObjectId(), system: 30, max_cap: 50 }],
  });
  return {
    moduleRef,
    stores,
    startSession,
    appendRequired,
    service: moduleRef.get(MissingOrdersService),
  };
}

/** The models the calls reached, in order. */
const modelsOf = (stores: ReturnType<typeof fakeMissingOrdersStores>) =>
  stores.calls.map((call) => `${call.model}.${call.method}`);

describe("the missing-orders port's wiring (#6402 Part 33)", () => {
  it('lists the service, the missing-orders port and the transaction port in AdminModule, which imports the data-access module', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(MissingOrdersService);
    expect(providers).toContain(MISSING_ORDERS_PORT_PROVIDER);
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toEqual(
      expect.arrayContaining([DataAccessModule]),
    );
  });

  it('gives the service the tracer and the activity service, optional, then the two ports, required, and no model', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', MissingOrdersService),
    ).toEqual([
      MissingOrderPartnerTracer,
      AdminActivityService,
      MissingOrdersPort,
      TransactionPort,
    ]);
    expect(
      [
        ...(Reflect.getMetadata(
          OPTIONAL_DEPS_METADATA,
          MissingOrdersService,
        ) as number[]),
      ].sort(),
    ).toEqual([0, 1]);
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MissingOrdersService) ??
        [],
    ).toEqual([]);
  });

  it.each([
    ['the missing-orders port', MissingOrdersPort],
    ['the transaction port', TransactionPort],
  ])('refuses to boot a module without %s', async (_name, port) => {
    const boot = Test.createTestingModule({ providers: [MissingOrdersService] })
      .useMocker((token) => (token === port ? undefined : {}))
      .compile();
    await expect(boot).rejects.toThrow(port.name);
  });

  it('injects each model of the adapter by its own token, the last three optional', () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoMissingOrdersAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    )
      .map((entry) => [entry.index, entry.param])
      .sort(([a], [b]) => (a as number) - (b as number));
    expect(declared).toEqual([
      [0, getModelToken(MissionOrder.name)],
      [1, getModelToken(Offer.name)],
      [2, getModelToken(User.name)],
      [3, getModelToken(Conversion.name)],
      [4, getModelToken(FeeRate.name)],
    ]);
    expect(
      [
        ...(Reflect.getMetadata(
          OPTIONAL_DEPS_METADATA,
          MongoMissingOrdersAdapter,
        ) as number[]),
      ].sort(),
    ).toEqual([2, 3, 4]);
  });

  it('provides the missing-orders port by its MongoDB adapter, and the transaction port by its own', async () => {
    const { moduleRef } = await wired();
    expect(moduleRef.get(MissingOrdersPort)).toBeInstanceOf(
      MongoMissingOrdersAdapter,
    );
    expect(moduleRef.get(TransactionPort)).toBeInstanceOf(
      MongoTransactionAdapter,
    );
  });

  it('reads the members, claims, programmes, conversions and fee rate from the models of their own tokens', async () => {
    const { service, stores } = await wired();
    const page = await service.findAll({}, VIETNAM_TEAM);
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({ merchantName: 'Alpha' });
    expect(modelsOf(stores)).toEqual([
      'User.find',
      'MissionOrder.find',
      'MissionOrder.countDocuments',
      'Offer.find',
      'Conversion.find',
      'Offer.find',
      'FeeRate.findOne',
    ]);
  });

  it('runs a hand-off in a transaction of the connection, on the claim model, its activity row on the run session', async () => {
    const { service, stores, startSession, appendRequired } =
      await wired(false);
    await service.submit(
      CLAIM.toHexString(),
      { adminId: 'admin-1', adminName: 'Ops' },
      HQ_ACCESS,
    );
    expect(startSession).toHaveBeenCalledTimes(1);
    expect(appendRequired).toHaveBeenCalledTimes(1);
    expect(appendRequired.mock.calls[0][1]).toBeInstanceOf(
      FakeMissingOrdersSession,
    );
    expect(modelsOf(stores)).toEqual([
      'MissionOrder.findById',
      'User.findById',
      'Conversion.find',
      'MissionOrder.findOneAndUpdate',
    ]);
    expect(stores.storedClaims()[0]).toMatchObject({
      status: 'under_review',
      partner_submitted_by: 'admin-1',
    });
  });

  it('runs a note in a transaction of the connection, on the claim model, its activity row on the run session', async () => {
    const { service, stores, startSession, appendRequired } =
      await wired(false);
    await service.addNote(
      CLAIM.toHexString(),
      'admin-1',
      'Ops',
      'Asked the partner',
      HQ_ACCESS,
    );
    expect(startSession).toHaveBeenCalledTimes(1);
    expect(appendRequired.mock.calls[0][1]).toBeInstanceOf(
      FakeMissingOrdersSession,
    );
    expect(modelsOf(stores)).toEqual([
      'MissionOrder.findById',
      'User.findById',
      'MissionOrder.findByIdAndUpdate',
    ]);
  });
});
