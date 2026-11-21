import { readFileSync } from 'node:fs';
import path from 'node:path';

import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { UserReadPort } from 'src/user/user-read.port';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  MEMBER_SUMMARY_PORT_PROVIDER,
  MongoMemberSummaryAdapter,
} from './member-summary.mongo.adapter';
import { MemberSummaryPort } from './member-summary.port';
import { MemberSummaryService } from './member-summary.service';
import { fakeMemberReadModels } from './testing/fake-member-read-models';

/**
 * #6402 Part 6: what `MongoMemberSummaryAdapter` sends, in CI. Each
 * aggregation is compared with main's service pipeline, written out here as
 * its own literal (not imported from the adapter), stage for stage, with the
 * key order of every stage checked as JSON: a pipeline reaches the wire as
 * written. The rest pins the build-time throw, the wiring, the service's
 * dependencies and the lint list.
 */
const ID = '640206010000000000000abc';
const ID_IN_CAPITALS = ID.toUpperCase();

/** Main's `$match` member clause: the id as an ObjectId, then as typed. */
const userMatch = (typed: string) => ({
  $in: [new Types.ObjectId(typed), typed],
});

const MAIN_CONVERSIONS = (typed: string) => [
  {
    $match: {
      user_id: userMatch(typed),
      conversion_status: { $ne: 'rejected' },
    },
  },
  {
    $group: {
      _id: { $ifNull: ['$currency', 'THB'] },
      count: { $sum: 1 },
      cashback_total: { $sum: { $ifNull: ['$locked_cashback', 0] } },
    },
  },
];

const MAIN_WITHDRAWALS = (typed: string) => [
  {
    $match: {
      user_id: userMatch(typed),
      status: { $nin: ['rejected', 'returned'] },
      $or: [
        { parent_withdraw_id: null },
        { parent_withdraw_id: { $exists: false } },
      ],
    },
  },
  {
    $group: {
      _id: { $ifNull: ['$currency', 'THB'] },
      count: { $sum: 1 },
      withdrawn_total: { $sum: { $ifNull: ['$amount_net', 0] } },
    },
  },
];

function adapterOverFakes() {
  const models = fakeMemberReadModels();
  return {
    models,
    port: new MongoMemberSummaryAdapter(
      models.conversions as never,
      models.withdraws as never,
    ),
  };
}

describe('MongoMemberSummaryAdapter query shapes (#6402 Part 6)', () => {
  it.each([
    ['conversionTotals', 'Conversion', MAIN_CONVERSIONS],
    ['withdrawalTotals', 'Withdraw', MAIN_WITHDRAWALS],
  ] as const)(
    '%s sends the pipeline of main to the %s model, with the 5-second time limit',
    async (method, model, main) => {
      const { models, port } = adapterOverFakes();
      await port[method](ID_IN_CAPITALS);
      expect(models.calls).toStrictEqual([
        {
          model,
          method: 'aggregate',
          chain: ['option', 'exec'],
          pipeline: main(ID_IN_CAPITALS),
          options: { maxTimeMS: 5000 },
        },
      ]);
      expect(JSON.stringify(models.calls[0].pipeline)).toBe(
        JSON.stringify(main(ID_IN_CAPITALS)),
      );
      // The ObjectId arm is an ObjectId; the text arm keeps the capitals typed.
      const match = models.calls[0].pipeline?.[0].$match as {
        user_id: { $in: unknown[] };
      };
      expect(match.user_id.$in[0]).toBeInstanceOf(Types.ObjectId);
      expect(match.user_id.$in[1]).toBe(ID_IN_CAPITALS);
    },
  );

  it.each([
    ['conversionTotals', 'conversions'],
    ['withdrawalTotals', 'withdraws'],
  ] as const)(
    '%s throws at once with the error of a read that cannot even be built, as the Promise.all array of main did',
    (method, model) => {
      const { models, port } = adapterOverFakes();
      const error = new Error('the read cannot be built');
      models[model].throwAtBuild = error;
      let thrown: unknown;
      let pending: unknown;
      try {
        pending = port[method](ID);
      } catch (caught) {
        thrown = caught;
      }
      // A read that rejects instead must fail this test, not the run.
      if (pending instanceof Promise) pending.catch(() => undefined);
      expect(thrown).toBe(error);
    },
  );
});

describe('the member summary port wiring (#6402 Part 6)', () => {
  it('provides the port by its MongoDB adapter, each read on its own model', async () => {
    const models = fakeMemberReadModels();
    const moduleRef = await Test.createTestingModule({
      providers: [
        MEMBER_SUMMARY_PORT_PROVIDER,
        {
          provide: getModelToken(Conversion.name),
          useValue: models.conversions,
        },
        { provide: getModelToken(Withdraw.name), useValue: models.withdraws },
      ],
    }).compile();
    const port = moduleRef.get(MemberSummaryPort);
    expect(port).toBeInstanceOf(MongoMemberSummaryAdapter);
    await port.conversionTotals(ID);
    await port.withdrawalTotals(ID);
    expect(models.calls.map((call) => call.model)).toEqual([
      Conversion.name,
      Withdraw.name,
    ]);
  });

  it('builds the service on its two ports alone: no model is injected into it', () => {
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MemberSummaryService) ??
        [],
    ).toEqual([]);
    expect(
      Reflect.getMetadata('design:paramtypes', MemberSummaryService),
    ).toEqual([UserReadPort, MemberSummaryPort]);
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
    expect(entries).toContain('admin/member-summary');
  });
});
