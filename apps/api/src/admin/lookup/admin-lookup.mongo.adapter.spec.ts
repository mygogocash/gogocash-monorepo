import { readFileSync } from 'node:fs';
import path from 'node:path';

import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { TRACKED_ORDER_PROJECTION } from 'src/offer/missing-order-tracked-order';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { UserReadPort } from 'src/user/user-read.port';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  fakeMemberReadModels,
  type FakeReadCall,
} from '../member-summary/testing/fake-member-read-models';
import {
  ADMIN_LOOKUP_PORT_PROVIDER,
  MongoAdminLookupAdapter,
} from './admin-lookup.mongo.adapter';
import { AdminLookupPort } from './admin-lookup.port';
import { AdminLookupService } from './admin-lookup.service';

/**
 * #6402 Part 6: what `MongoAdminLookupAdapter` sends, in CI. Each read is
 * compared with main's service query, written out here as its own literal
 * (not imported from the adapter): the model, the filter with its keys in
 * order, the projection, the sort, the limit, the 3-second time limit, the
 * hint and the chain, lean flag included, which no recording shows. The rest
 * pins the build-time behaviour of each read, the wiring, the service's
 * dependencies and the lint list.
 */
const ID = '640206030000000000000abc';
const ID_IN_CAPITALS = ID.toUpperCase();
const MIXED = ['VN', 'TH'] as const;
const MIXED_SCOPE = { $in: ['VN', 'TH', null] };

const MAIN_CONVERSION_PROJECTION = `${TRACKED_ORDER_PROJECTION} user_id market`;
const MAIN_PAYOUT_PROJECTION = {
  _id: 1,
  user_id: 1,
  status: 1,
  market: 1,
  createdAt: 1,
};
const MAIN_CLAIM_PROJECTION = {
  _id: 1,
  user_id: 1,
  order_id: 1,
  orderId: 1,
  status: 1,
  createdAt: 1,
  'offer_snapshot.name': 1,
};

function adapterOverFakes() {
  const models = fakeMemberReadModels();
  return {
    models,
    port: new MongoAdminLookupAdapter(
      models.conversions as never,
      models.withdraws as never,
      models.claims as never,
    ),
  };
}

const SHAPES: Array<
  [string, (port: AdminLookupPort) => Promise<unknown>, FakeReadCall]
> = [
  [
    'findConversionsById',
    (port) => port.findConversionsById('640206001', [...MIXED], 11),
    {
      model: 'Conversion',
      method: 'find',
      chain: ['select', 'sort', 'limit', 'maxTimeMS', 'lean', 'exec'],
      filter: {
        conversion_id: { $in: ['640206001', 640206001] },
        market: MIXED_SCOPE,
      },
      select: MAIN_CONVERSION_PROJECTION,
      sort: { datetime_conversion: -1 },
      limit: 11,
      maxTimeMS: 3000,
      lean: true,
    },
  ],
  [
    'findConversionsByOrderKey',
    (port) => port.findConversionsByOrderKey('ORD-1', [...MIXED], 11),
    {
      model: 'Conversion',
      method: 'find',
      chain: ['select', 'sort', 'limit', 'maxTimeMS', 'hint', 'lean', 'exec'],
      filter: { order_number_keys: 'ORD-1', market: MIXED_SCOPE },
      select: MAIN_CONVERSION_PROJECTION,
      sort: { datetime_conversion: -1 },
      limit: 11,
      maxTimeMS: 3000,
      hint: 'conversion_order_number_keys_v1',
      lean: true,
    },
  ],
  [
    'findPayoutById',
    (port) => port.findPayoutById(ID_IN_CAPITALS, [...MIXED]),
    {
      model: 'Withdraw',
      method: 'find',
      chain: ['select', 'limit', 'maxTimeMS', 'lean', 'exec'],
      filter: { _id: new Types.ObjectId(ID), market: MIXED_SCOPE },
      select: MAIN_PAYOUT_PROJECTION,
      limit: 1,
      maxTimeMS: 3000,
      lean: true,
    },
  ],
  [
    'findClaimById',
    (port) => port.findClaimById(ID_IN_CAPITALS),
    {
      model: 'MissionOrder',
      method: 'find',
      chain: ['select', 'limit', 'maxTimeMS', 'lean', 'exec'],
      filter: { _id: new Types.ObjectId(ID) },
      select: MAIN_CLAIM_PROJECTION,
      limit: 1,
      maxTimeMS: 3000,
      lean: true,
    },
  ],
];

describe('MongoAdminLookupAdapter query shapes (#6402 Part 6)', () => {
  it.each(SHAPES)(
    '%s sends the query of main, in a mixed set of markets',
    async (_name, read, main) => {
      const { models, port } = adapterOverFakes();
      await read(port);
      expect(models.calls).toStrictEqual([main]);
      expect(JSON.stringify(models.calls[0].filter)).toBe(
        JSON.stringify(main.filter),
      );
      expect(JSON.stringify(models.calls[0].select)).toBe(
        JSON.stringify(main.select),
      );
    },
  );

  it('adds no market clause for head office', async () => {
    const { models, port } = adapterOverFakes();
    await port.findConversionsById('640206001', 'all', 11);
    await port.findConversionsByOrderKey('ORD-1', 'all', 11);
    await port.findPayoutById(ID, 'all');
    expect(models.calls.map((call) => call.filter)).toStrictEqual([
      { conversion_id: { $in: ['640206001', 640206001] } },
      { order_number_keys: 'ORD-1' },
      { _id: new Types.ObjectId(ID) },
    ]);
  });

  it.each(['findConversionsById', 'findConversionsByOrderKey'] as const)(
    '%s rejects with the error of a read that cannot even be built, and does not throw at once',
    async (method) => {
      const { models, port } = adapterOverFakes();
      const error = new Error('the read cannot be built');
      models.conversions.throwAtBuild = error;
      let pending: Promise<unknown> | undefined;
      expect(() => {
        pending = port[method]('640206001', 'all', 11);
      }).not.toThrow();
      await expect(pending).rejects.toBe(error);
    },
  );

  it.each([
    ['findPayoutById', 'withdraws'],
    ['findClaimById', 'claims'],
  ] as const)(
    '%s throws at once with the error of a read that cannot even be built, as the Promise.all array of main did',
    (method, model) => {
      const { models, port } = adapterOverFakes();
      const error = new Error('the read cannot be built');
      models[model].throwAtBuild = error;
      let thrown: unknown;
      let pending: unknown;
      try {
        pending =
          method === 'findPayoutById'
            ? port.findPayoutById(ID, 'all')
            : port.findClaimById(ID);
      } catch (caught) {
        thrown = caught;
      }
      // A read that rejects instead must fail this test, not the run.
      if (pending instanceof Promise) pending.catch(() => undefined);
      expect(thrown).toBe(error);
    },
  );
});

describe('the palette lookup port wiring (#6402 Part 6)', () => {
  it('provides the port by its MongoDB adapter, each read on its own model', async () => {
    const models = fakeMemberReadModels();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_LOOKUP_PORT_PROVIDER,
        {
          provide: getModelToken(Conversion.name),
          useValue: models.conversions,
        },
        { provide: getModelToken(Withdraw.name), useValue: models.withdraws },
        { provide: getModelToken(MissionOrder.name), useValue: models.claims },
      ],
    }).compile();
    const port = moduleRef.get(AdminLookupPort);
    expect(port).toBeInstanceOf(MongoAdminLookupAdapter);
    await port.findConversionsById('640206001', 'all', 11);
    await port.findConversionsByOrderKey('ORD-1', 'all', 11);
    await port.findPayoutById(ID, 'all');
    await port.findClaimById(ID);
    expect(models.calls.map((call) => call.model)).toEqual([
      Conversion.name,
      Conversion.name,
      Withdraw.name,
      MissionOrder.name,
    ]);
  });

  it('builds the service on its two ports alone: no model is injected into it', () => {
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, AdminLookupService) ??
        [],
    ).toEqual([]);
    expect(
      Reflect.getMetadata('design:paramtypes', AdminLookupService),
    ).toEqual([UserReadPort, AdminLookupPort]);
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * into the service again fails `lint:ci`. Read as the stage-1 audit reads
   * the list (`audit/stage-1-modules.ts`).
   */
  it("lists the folder on the data-access layer's lint list", () => {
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
    expect(entries).toContain('admin/lookup');
  });
});
