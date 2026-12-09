import { Logger } from '@nestjs/common';
import {
  MODULE_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { AdminModule } from 'src/admin/admin.module';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { UserDataModule } from 'src/user/user-data.module';
import { UserReadPort } from 'src/user/user-read.port';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import { UniversalSearchController } from './universal-search.controller';
import {
  MongoUniversalSearchAdapter,
  UNIVERSAL_SEARCH_PORT_PROVIDER,
} from './universal-search.mongo.adapter';
import {
  UniversalSearchPort,
  type UniversalSearchRow,
} from './universal-search.port';
import { UniversalSearchService } from './universal-search.service';

/**
 * #6402 Part 8: `UniversalSearchService` on a stub port, and how the port is
 * wired. A read that went back to a model would send today's command, so the
 * recordings cannot see it; here the service has no model to reach. Pinned:
 * what the service asks the port for (the admin's markets, the requested
 * limit for the seed reads, 20 for the linked reads, 10 per traced claim), in
 * the order the recorded failure steps count, which four failed reads the
 * search survives (with its flag and its log line) and which fail it with the
 * store's own error, and that a read that throws at once is caught like one
 * that rejects.
 */
type PortMethod = keyof UniversalSearchPort;
type Call = [PortMethod, ...unknown[]];

const MEMBER = '640208010000000000000001';
const CLAIM = '640208030000000000000001';
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const METHODS: PortMethod[] = [
  'findConversionsById',
  'findConversionsByIds',
  'findConversionsOfMembers',
  'findConversionsByOrderKey',
  'findMemberConversionsForOrder',
  'findClaims',
  'findClaimsOfMembers',
  'findTapById',
  'findTapsOfMembers',
  'findPayoutById',
  'findPayoutsOfMembers',
  'findCompensationsOfMembers',
];

/** A port whose every read answers `answers[method]` (no rows by default), keeping each call. */
function stubPort(
  answers: Partial<
    Record<PortMethod, (...args: unknown[]) => Promise<UniversalSearchRow[]>>
  > = {},
) {
  const calls: Call[] = [];
  const port = Object.fromEntries(
    METHODS.map((method) => [
      method,
      (...args: unknown[]) => {
        calls.push([method, ...args]);
        return answers[method] ? answers[method](...args) : Promise.resolve([]);
      },
    ]),
  ) as unknown as UniversalSearchPort;
  return { port, calls };
}

/** Member 1, in Thailand, as the user read port answers it. */
const users = () => ({
  listMembersForUniversalSearch: jest.fn(async () => [
    { _id: new Types.ObjectId(MEMBER), market: 'TH' },
  ]),
  findUniversalSearchMembersByIds: jest.fn(async () => [
    { _id: new Types.ObjectId(MEMBER), market: 'TH' },
  ]),
});

/** A claim of member 1 for ORD-1001 that links partner record 640208001. */
const CLAIM_ROW: UniversalSearchRow = {
  _id: CLAIM,
  user_id: MEMBER,
  order_id: 'ORD-1001',
  status: 'pending',
  partner_record_conversion_ids: ['640208001'],
};

function search(
  port: UniversalSearchPort,
  query: string,
  access: AdminGeoAccess = HQ_ACCESS,
  includeCompensations = true,
) {
  return new UniversalSearchService(users() as never, port).search(
    query,
    { includeCompensations },
    access,
  );
}

describe('UniversalSearchService on its port (#6402 Part 8)', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('asks the port for the seeds of a member id, then every linked read of the member, in the order the recordings count', async () => {
    const { port, calls } = stubPort();
    await search(port, MEMBER, TH);
    expect(calls).toStrictEqual([
      ['findClaims', { claimId: MEMBER }, 5],
      ['findTapById', MEMBER, 5],
      ['findPayoutById', MEMBER, ['TH'], 5],
      ['findConversionsOfMembers', [MEMBER], ['TH'], 20],
      ['findClaimsOfMembers', [MEMBER], 20],
      ['findTapsOfMembers', [MEMBER], 20],
      ['findPayoutsOfMembers', [MEMBER], ['TH'], 20],
      ['findCompensationsOfMembers', [MEMBER], 20],
    ]);
  });

  it('asks for no compensation for a caller who may not open the Rewards history', async () => {
    const { port, calls } = stubPort();
    await search(port, MEMBER, HQ_ACCESS, false);
    expect(calls.map(([method]) => method)).not.toContain(
      'findCompensationsOfMembers',
    );
  });

  it('asks for an order number by its key last among the seeds, then the claim links and its trace', async () => {
    const { port, calls } = stubPort({
      findClaims: async () => [CLAIM_ROW],
    });
    await search(port, 'ord-1001', TH, false);
    expect(calls).toStrictEqual([
      ['findClaims', { orderNumber: 'ord-1001' }, 5],
      ['findConversionsByOrderKey', 'ORD-1001', ['TH'], 20],
      ['findConversionsOfMembers', [MEMBER], ['TH'], 20],
      ['findClaimsOfMembers', [MEMBER], 20],
      ['findTapsOfMembers', [MEMBER], 20],
      ['findPayoutsOfMembers', [MEMBER], ['TH'], 20],
      ['findConversionsByIds', [640208001], ['TH'], 20],
      ['findMemberConversionsForOrder', MEMBER, 'ORD-1001', ['TH'], 10],
    ]);
  });

  it('asks for a typed partner record by its id text with the requested limit', async () => {
    const { port, calls } = stubPort();
    await search(port, '640208001', TH);
    expect(calls[0]).toStrictEqual([
      'findConversionsById',
      '640208001',
      ['TH'],
      5,
    ]);
  });

  it('asks for a tap reference by the id inside it, and follows no member when the tap has none', async () => {
    const { port, calls } = stubPort({
      findTapById: async () => [{ _id: '640208040000000000000001' }],
    });
    await search(port, 't_640208040000000000000001');
    expect(calls).toStrictEqual([
      ['findTapById', '640208040000000000000001', 5],
    ]);
  });

  describe('the four reads the search survives', () => {
    const failing =
      (reason: unknown) => async (): Promise<UniversalSearchRow[]> => {
        throw reason;
      };
    const thrownAtOnce =
      (reason: unknown) => (): Promise<UniversalSearchRow[]> => {
        throw reason;
      };
    const warned = () => warn.mock.calls.map((call) => String(call[0]));

    for (const [label, makeFailure, logged] of [
      ['rejects with an error', failing, 'Error'],
      ['rejects with something that is not an error', failing, 'unknown'],
      ['throws at once', thrownAtOnce, 'Error'],
    ] as const) {
      const reason = logged === 'unknown' ? 'refused' : new Error('store down');

      it(`says claims, taps and compensations are unavailable when their member read ${label}`, async () => {
        const { port } = stubPort({
          findClaimsOfMembers: makeFailure(reason),
          findTapsOfMembers: makeFailure(reason),
          findCompensationsOfMembers: makeFailure(reason),
        });
        const result = await search(port, MEMBER);
        expect(result).toMatchObject({
          claims_unavailable: true,
          taps_unavailable: true,
          compensations_unavailable: true,
        });
        expect(warned().sort()).toStrictEqual(
          [
            `universal search: claim read failed (${logged})`,
            `universal search: compensation read failed (${logged})`,
            `universal search: member tap read failed (${logged})`,
          ].sort(),
        );
      });

      it(`says the order key is unavailable when its read ${label}, and sets no flag when the claim seed read does`, async () => {
        const { port } = stubPort({
          findConversionsByOrderKey: makeFailure(reason),
          findClaims: makeFailure(reason),
        });
        const result = await search(port, 'ORD-1001');
        expect(result.order_key_unavailable).toBe(true);
        expect(result).not.toHaveProperty('claims_unavailable');
        expect(warned().sort()).toStrictEqual(
          [
            `universal search: claim read failed (${logged})`,
            `universal search: order key read failed (${logged})`,
          ].sort(),
        );
      });
    }
  });

  describe('every other read fails the search with the store error, swallowed nowhere', () => {
    const down = new Error('store down');
    const reject = async (): Promise<UniversalSearchRow[]> => {
      throw down;
    };
    const cases: Array<
      [
        PortMethod,
        string,
        Partial<Record<PortMethod, () => Promise<UniversalSearchRow[]>>>,
      ]
    > = [
      ['findConversionsById', '640208001', {}],
      ['findTapById', MEMBER, {}],
      ['findPayoutById', MEMBER, {}],
      ['findConversionsOfMembers', MEMBER, {}],
      ['findPayoutsOfMembers', MEMBER, {}],
      [
        'findConversionsByIds',
        'ORD-1001',
        { findClaims: async () => [CLAIM_ROW] },
      ],
      [
        'findMemberConversionsForOrder',
        'ORD-1001',
        { findClaims: async () => [CLAIM_ROW] },
      ],
    ];
    for (const [method, query, rest] of cases) {
      it(`${method}`, async () => {
        const { port } = stubPort({ ...rest, [method]: reject });
        await expect(search(port, query)).rejects.toBe(down);
        expect(warn).not.toHaveBeenCalled();
      });
    }
  });
});

describe('admin universal search wiring (#6402 Part 8)', () => {
  const metadataOf = (key: string, target: unknown): unknown[] =>
    (Reflect.getMetadata(key, target as object) as unknown[] | undefined) ?? [];
  const featureModelTokens = (): unknown[] =>
    metadataOf(MODULE_METADATA.IMPORTS, AdminModule).flatMap((imported) =>
      (
        (imported as { providers?: Array<{ provide?: unknown }> }).providers ??
        []
      ).map((provider) => provider.provide),
    );
  const ADAPTER_MODELS = [
    Conversion.name,
    MissionOrder.name,
    TrackingTap.name,
    Withdraw.name,
    WalletAdjustment.name,
  ];

  it('AdminModule lists the controller, the service and the port provider, imports the user read port, and registers every model the adapter injects', () => {
    expect(metadataOf(MODULE_METADATA.CONTROLLERS, AdminModule)).toContain(
      UniversalSearchController,
    );
    const providers = metadataOf(MODULE_METADATA.PROVIDERS, AdminModule);
    expect(providers).toContain(UniversalSearchService);
    expect(providers).toContain(UNIVERSAL_SEARCH_PORT_PROVIDER);
    expect(metadataOf(MODULE_METADATA.IMPORTS, AdminModule)).toContain(
      UserDataModule,
    );
    for (const name of ADAPTER_MODELS) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });

  it('the service takes the user read port and the search port by type, and injects nothing by token', () => {
    expect(metadataOf(PARAMTYPES_METADATA, UniversalSearchService)).toEqual([
      UserReadPort,
      UniversalSearchPort,
    ]);
    expect(
      metadataOf(SELF_DECLARED_DEPS_METADATA, UniversalSearchService),
    ).toEqual([]);
  });

  it('the provider binds the port via a switching FactoryProvider', () => {
    expect(UNIVERSAL_SEARCH_PORT_PROVIDER).toMatchObject({
      provide: UniversalSearchPort,
      useFactory: expect.any(Function),
    });
  });

  it('the adapter injects the five models, each into its own parameter', () => {
    const injected = metadataOf(
      SELF_DECLARED_DEPS_METADATA,
      MongoUniversalSearchAdapter,
    ) as Array<{ index: number; param: unknown }>;
    expect(
      [...injected].sort((a, b) => a.index - b.index).map((dep) => dep.param),
    ).toEqual(ADAPTER_MODELS.map((name) => getModelToken(name)));
  });

  it('a module built from the provider reads each collection through its own model', async () => {
    // A distinct stand-in per model: each refuses every read with its own name.
    const standIn = (name: string) => ({
      find: () => {
        throw new Error(`read on ${name}`);
      },
    });
    const moduleRef = await Test.createTestingModule({
      providers: [
        UNIVERSAL_SEARCH_PORT_PROVIDER,
        ...ADAPTER_MODELS.map((name) => ({
          provide: getModelToken(name),
          useValue: standIn(name),
        })),
      ],
    }).compile();
    const port = moduleRef.get(UniversalSearchPort);
    expect(port).toBeInstanceOf(MongoUniversalSearchAdapter);
    const reads: Array<[string, () => Promise<unknown>]> = [
      ['Conversion', () => port.findConversionsById('1', 'all', 5)],
      ['Conversion', () => port.findConversionsByIds([1], 'all', 20)],
      ['Conversion', () => port.findConversionsOfMembers([MEMBER], 'all', 20)],
      ['Conversion', () => port.findConversionsByOrderKey('ORD-1', 'all', 20)],
      [
        'Conversion',
        () => port.findMemberConversionsForOrder(MEMBER, 'ORD-1', 'all', 10),
      ],
      ['MissionOrder', () => port.findClaims({ orderNumber: 'ORD-1' }, 5)],
      ['MissionOrder', () => port.findClaimsOfMembers([MEMBER], 20)],
      ['TrackingTap', () => port.findTapById(MEMBER, 5)],
      ['TrackingTap', () => port.findTapsOfMembers([MEMBER], 20)],
      ['Withdraw', () => port.findPayoutById(MEMBER, 'all', 5)],
      ['Withdraw', () => port.findPayoutsOfMembers([MEMBER], 'all', 20)],
      ['WalletAdjustment', () => port.findCompensationsOfMembers([MEMBER], 20)],
    ];
    for (const [model, read] of reads) {
      await expect(read()).rejects.toThrow(`read on ${model}`);
    }
  });
});
