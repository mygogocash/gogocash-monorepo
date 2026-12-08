import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import type { FactoryProvider, Provider } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminModule } from '../admin.module';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MissingOrderPartnerRecordSync } from './missing-order-partner-record.sync';
import { MissingOrderPartnerTracer } from './missing-order-partner-tracer.service';
import {
  MISSING_ORDERS_PORT_PROVIDER,
  MongoMissingOrdersAdapter,
} from './missing-orders.mongo.adapter';
import { MissingOrdersPort } from './missing-orders.port';
import { PostgresMissingOrdersAdapter } from './missing-orders.postgres.adapter';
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
  const recordedSessions: unknown[] = [];
  const appendRequired = jest.fn(async (_entry: unknown, tx: unknown) => {
    if (tx && typeof tx === 'object' && 'kind' in tx) {
      recordedSessions.push(mongoSessionOf(tx as never));
    }
  });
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
      {
        provide: AdminActivityService,
        useValue: { appendRequiredInTx: appendRequired },
      },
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
    recordedSessions,
    service: moduleRef.get(MissingOrdersService),
  };
}

/** The models the calls reached, in order. */
const modelsOf = (stores: ReturnType<typeof fakeMissingOrdersStores>) =>
  stores.calls.map((call) => `${call.model}.${call.method}`);

describe("the missing-orders port's wiring (#6402 Part 33)", () => {
  const VALID_POSTGRES_URL =
    'postgresql://user:pass@localhost:5432/gogocash?sslmode=require';
  let originalDataStore: string | undefined;
  let originalPostgresUrl: string | undefined;

  beforeEach(() => {
    originalDataStore = process.env.DATA_STORE;
    originalPostgresUrl = process.env.POSTGRES_URL;
  });

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  function findFactoryProvider(
    providers: Provider[],
    token: unknown,
  ): FactoryProvider {
    const match = providers.find(
      (provider): provider is FactoryProvider =>
        typeof provider === 'object' &&
        provider !== null &&
        'provide' in provider &&
        provider.provide === token &&
        'useFactory' in provider,
    );
    if (!match) {
      throw new Error(`FactoryProvider for ${String(token)} not found`);
    }
    return match;
  }

  it('lists the service, the store-switched missing-orders port and the transaction port in AdminModule, which imports the data-access module', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as Provider[];
    expect(providers).toContain(MissingOrdersService);
    expect(providers).toContain(MongoMissingOrdersAdapter);
    expect(findFactoryProvider(providers, MissingOrdersPort)).toBeDefined();
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toEqual(
      expect.arrayContaining([DataAccessModule]),
    );
  });

  it('switches MissingOrdersPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as Provider[];
    const stores = fakeMissingOrdersStores();
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildModule = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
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
          {
            provide: getModelToken(FeeRate.name),
            useValue: stores.feeRateModel,
          },
          {
            provide: getModelToken(Deeplink.name),
            useValue: stores.deeplinkModel,
          },
          {
            provide: getModelToken(GototrackActivationEvent.name),
            useValue: stores.activationModel,
          },
          {
            provide: getModelToken(TrackingTap.name),
            useValue: stores.trackingTapModel,
          },
          MongoMissingOrdersAdapter,
          findFactoryProvider(providers, MissingOrdersPort),
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(MissingOrdersPort)).toBeInstanceOf(
      MongoMissingOrdersAdapter,
    );

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(MissingOrdersPort)).toBeInstanceOf(
      PostgresMissingOrdersAdapter,
    );

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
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

  it('injects each model of the adapter by its own token, the last six optional', () => {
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
      [5, getModelToken(Deeplink.name)],
      [6, getModelToken(GototrackActivationEvent.name)],
      [7, getModelToken(TrackingTap.name)],
    ]);
    expect(
      [
        ...(Reflect.getMetadata(
          OPTIONAL_DEPS_METADATA,
          MongoMissingOrdersAdapter,
        ) as number[]),
      ].sort(),
    ).toEqual([2, 3, 4, 5, 6, 7]);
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
    const { service, stores, startSession, appendRequired, recordedSessions } =
      await wired(false);
    await service.submit(
      CLAIM.toHexString(),
      { adminId: 'admin-1', adminName: 'Ops' },
      HQ_ACCESS,
    );
    expect(startSession).toHaveBeenCalledTimes(1);
    expect(appendRequired).toHaveBeenCalledTimes(1);
    expect(recordedSessions[0]).toBeInstanceOf(FakeMissingOrdersSession);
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
    const { service, stores, startSession, appendRequired, recordedSessions } =
      await wired(false);
    await service.addNote(
      CLAIM.toHexString(),
      'admin-1',
      'Ops',
      'Asked the partner',
      HQ_ACCESS,
    );
    expect(startSession).toHaveBeenCalledTimes(1);
    expect(appendRequired).toHaveBeenCalledTimes(1);
    expect(recordedSessions[0]).toBeInstanceOf(FakeMissingOrdersSession);
    expect(modelsOf(stores)).toEqual([
      'MissionOrder.findById',
      'User.findById',
      'MissionOrder.findByIdAndUpdate',
    ]);
  });
});

/**
 * #6402 Part 34: the tracer and the partner-record sync take the
 * missing-orders port, required, and inject no model of their own; the adapter
 * reads each of their rows from the model of its own token.
 */
const TAP_WINDOW = {
  from: new Date('2026-09-01T00:00:00.000Z'),
  to: new Date('2026-10-01T00:00:00.000Z'),
};

/** The port as the module wires it when only its two required models exist. */
async function portWithoutOptionalModels() {
  const stores = fakeMissingOrdersStores();
  const moduleRef = await Test.createTestingModule({
    providers: [
      MISSING_ORDERS_PORT_PROVIDER,
      {
        provide: getModelToken(MissionOrder.name),
        useValue: stores.claimModel,
      },
      { provide: getModelToken(Offer.name), useValue: stores.offerModel },
    ],
  }).compile();
  return { port: moduleRef.get(MissingOrdersPort), stores };
}

/** The tracer, the sync and the port, with a distinct stand-in for each of the eight models. */
async function wiredTracerAndSync() {
  const stores = fakeMissingOrdersStores();
  const moduleRef = await Test.createTestingModule({
    providers: [
      MissingOrderPartnerTracer,
      MissingOrderPartnerRecordSync,
      MISSING_ORDERS_PORT_PROVIDER,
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
      {
        provide: getModelToken(Deeplink.name),
        useValue: stores.deeplinkModel,
      },
      {
        provide: getModelToken(GototrackActivationEvent.name),
        useValue: stores.activationModel,
      },
      {
        provide: getModelToken(TrackingTap.name),
        useValue: stores.trackingTapModel,
      },
    ],
  }).compile();
  return {
    stores,
    tracer: moduleRef.get(MissingOrderPartnerTracer),
    sync: moduleRef.get(MissingOrderPartnerRecordSync),
  };
}

describe("the partner tracer's and the partner-record sync's wiring (#6402 Part 34)", () => {
  /**
   * The whole folder is on the data-access layer's lint list, so a model
   * injected outside the adapter, in the tracer, the sync or any new file of
   * the folder, fails `lint:ci`. Read as the stage-1 audit reads the list
   * (`audit/stage-1-modules.ts`).
   */
  it("lists the whole admin/missing-orders folder, and not its service file alone, on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/missing-orders');
    expect(entries).not.toContain(
      'admin/missing-orders/missing-orders.service.ts',
    );
  });

  it('lists the tracer and the sync in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(MissingOrderPartnerTracer);
    expect(providers).toContain(MissingOrderPartnerRecordSync);
  });

  it.each([
    ['the tracer', MissingOrderPartnerTracer],
    ['the sync', MissingOrderPartnerRecordSync],
  ])(
    'gives %s the missing-orders port, required, and no model',
    (_name, service) => {
      expect(Reflect.getMetadata('design:paramtypes', service)).toEqual([
        MissingOrdersPort,
      ]);
      expect(
        Reflect.getMetadata(OPTIONAL_DEPS_METADATA, service) ?? [],
      ).toEqual([]);
      expect(
        Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, service) ?? [],
      ).toEqual([]);
    },
  );

  it.each([
    ['the tracer', MissingOrderPartnerTracer],
    ['the sync', MissingOrderPartnerRecordSync],
  ])(
    'refuses to boot %s without the missing-orders port',
    async (_name, service) => {
      const boot = Test.createTestingModule({ providers: [service] })
        .useMocker((token) => (token === MissingOrdersPort ? undefined : {}))
        .compile();
      await expect(boot).rejects.toThrow(MissingOrdersPort.name);
    },
  );

  it("reads the tracer's rows from the models of their own tokens, the four concurrent reads in the order they went out in", async () => {
    const { tracer, stores } = await wiredTracerAndSync();
    const purchase = new Date('2026-10-01T05:00:00.000Z');
    stores.insert({
      offers: [
        {
          _id: OFFER,
          offer_id: 6101,
          source: 'involve',
          offer_name: 'Alpha Affiliate',
          offer_name_display: 'Alpha',
        },
      ],
      deeplinks: [
        {
          _id: new Types.ObjectId(),
          user_id: MEMBER,
          source: 'involve',
          offer_id: 6101,
          click_date: [new Date('2026-09-30T05:00:00.000Z')],
          createdAt: new Date('2026-08-01T00:00:00.000Z'),
        },
      ],
    });
    const traced = await tracer.traceClaim({
      user_id: MEMBER,
      offer_id: OFFER,
      purchase_date: purchase,
    });
    expect(traced).toMatchObject({ found: true, tapCount: 1 });
    expect(modelsOf(stores)).toEqual([
      'Offer.findById',
      'Deeplink.find',
      'GototrackActivationEvent.find',
      'TrackingTap.find',
      'TrackingTap.findOne',
      'Offer.find',
    ]);
  });

  it("reads and writes the sync's rows through the models of their own tokens", async () => {
    const { sync, stores } = await wiredTracerAndSync();
    stores.insert({
      claims: [
        {
          _id: CLAIM,
          user_id: MEMBER,
          order_id: 'ORD-100100',
          status: 'pending',
          createdAt: FILED,
        },
      ],
      conversions: [
        {
          _id: new Types.ObjectId(),
          user_id: MEMBER,
          adv_sub2: 'ORD-100100',
          merchant_id: 1001,
          offer_name: 'Alpha Shop',
          conversion_id: 'CV-1',
          conversion_status: 'rejected',
          datetime_conversion: FILED,
        },
      ],
    });
    const result = await sync.run({ apply: true, now: FILED });
    expect(result).toMatchObject({ checked: 1, linked: 1, rejected: 1 });
    expect(modelsOf(stores)).toEqual([
      'MissionOrder.find',
      'Conversion.find',
      'MissionOrder.updateOne',
    ]);
    expect(stores.storedClaims()[0]).toMatchObject({
      status: 'rejected',
      resolved_by: 'partner_record',
    });
  });

  it.each([
    [
      'Deeplink',
      (port: MissingOrdersPort) =>
        port.findMemberLinkTaps(MEMBER.toHexString(), TAP_WINDOW),
    ],
    [
      'GototrackActivationEvent',
      (port: MissingOrdersPort) =>
        port.findMemberActivations(MEMBER.toHexString(), TAP_WINDOW),
    ],
    [
      'TrackingTap',
      (port: MissingOrdersPort) =>
        port.findMemberFailedTaps(MEMBER.toHexString(), TAP_WINDOW, 200),
    ],
    ['TrackingTap', (port: MissingOrdersPort) => port.findOldestTap()],
    [
      'Conversion',
      (port: MissingOrdersPort) =>
        port.findPartnerRecordConversions(MEMBER.toHexString(), 'ORD-1', 20),
    ],
  ])(
    'rejects naming the %s model when the module registers none, never answering empty, and sends nothing',
    async (name, read) => {
      const { port, stores } = await portWithoutOptionalModels();
      await expect(read(port)).rejects.toThrow(name);
      expect(stores.calls).toEqual([]);
    },
  );
});
