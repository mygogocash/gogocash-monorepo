import { readFileSync } from 'node:fs';
import path from 'node:path';

import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { fakeMemberReadModels } from '../member-summary/testing/fake-member-read-models';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  MongoWithdrawalDetailAdapter,
  WITHDRAWAL_DETAIL_PORT_PROVIDER,
} from './withdrawal-detail.mongo.adapter';
import {
  WITHDRAWAL_DETAIL_FIELDS,
  WithdrawalDetailPort,
  type WithdrawalDetailRow,
} from './withdrawal-detail.port';
import { WithdrawalDetailService } from './withdrawal-detail.service';

/**
 * #6402 Part 6: what `MongoWithdrawalDetailAdapter` sends, in CI. Each read is
 * compared with main's service query, written out here as its own literal
 * (not imported from the adapter): the method, the filter, the projection and
 * the chain, lean flag included, which no recording shows. The rest pins the
 * wiring: the provider, the model token, the service's one dependency, the
 * lint list, and the fields the port keeps.
 */
const ID = '640206010000000000000abc';
const ID_IN_CAPITALS = ID.toUpperCase();

function adapterOverFakes() {
  const models = fakeMemberReadModels();
  return {
    models,
    port: new MongoWithdrawalDetailAdapter(models.withdraws as never),
  };
}

describe('MongoWithdrawalDetailAdapter query shapes (#6402 Part 6)', () => {
  it('reads the withdrawal as main did: findOne by the id as typed, lean, with no projection and no time limit', async () => {
    const { models, port } = adapterOverFakes();
    await port.findWithdrawal(ID_IN_CAPITALS);
    expect(models.calls).toStrictEqual([
      {
        model: 'Withdraw',
        method: 'findOne',
        chain: ['lean', 'exec'],
        filter: { _id: ID_IN_CAPITALS },
        lean: true,
      },
    ]);
    expect(JSON.stringify(models.calls[0].filter)).toBe(
      JSON.stringify({ _id: ID_IN_CAPITALS }),
    );
  });

  it('reads the companion as main did: findOne by the parent as an ObjectId and a null void stamp, amount_total only, lean', async () => {
    const { models, port } = adapterOverFakes();
    await port.findLiveCompanion(ID);
    const main = {
      parent_withdraw_id: new Types.ObjectId(ID),
      mycashback_voided_at: null,
    };
    expect(models.calls).toStrictEqual([
      {
        model: 'Withdraw',
        method: 'findOne',
        chain: ['select', 'lean', 'exec'],
        filter: main,
        select: 'amount_total',
        lean: true,
      },
    ]);
    expect(models.calls[0].filter?.parent_withdraw_id).toBeInstanceOf(
      Types.ObjectId,
    );
    expect(JSON.stringify(models.calls[0].filter)).toBe(JSON.stringify(main));
  });

  it.each(['findWithdrawal', 'findLiveCompanion'] as const)(
    '%s rejects with the error of a read that cannot even be built, and does not throw at once',
    async (method) => {
      const { models, port } = adapterOverFakes();
      const error = new Error('the read cannot be built');
      models.withdraws.throwAtBuild = error;
      let pending: Promise<unknown> | undefined;
      expect(() => {
        pending = port[method](ID);
      }).not.toThrow();
      await expect(pending).rejects.toBe(error);
    },
  );
});

describe('the withdrawal detail port wiring (#6402 Part 6)', () => {
  const MODELS = [Withdraw, Conversion, MissionOrder] as const;

  it('provides the port by its MongoDB adapter, on the Withdraw model alone', async () => {
    // Each token has its own stand-in, so a crossed @InjectModel reads the
    // wrong one and its name shows in the call log.
    const models = fakeMemberReadModels();
    const standIn = {
      [Withdraw.name]: models.withdraws,
      [Conversion.name]: models.conversions,
      [MissionOrder.name]: models.claims,
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        WITHDRAWAL_DETAIL_PORT_PROVIDER,
        ...MODELS.map((model) => ({
          provide: getModelToken(model.name),
          useValue: standIn[model.name],
        })),
      ],
    }).compile();
    const port = moduleRef.get(WithdrawalDetailPort);
    expect(port).toBeInstanceOf(MongoWithdrawalDetailAdapter);
    await port.findWithdrawal(ID);
    await port.findLiveCompanion(ID);
    expect(models.calls.map((call) => call.model)).toEqual([
      Withdraw.name,
      Withdraw.name,
    ]);
  });

  it('builds the service on the port alone: no model is injected into it', () => {
    expect(
      Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        WithdrawalDetailService,
      ) ?? [],
    ).toEqual([]);
    expect(
      Reflect.getMetadata('design:paramtypes', WithdrawalDetailService),
    ).toEqual([WithdrawalDetailPort]);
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
    expect(entries).toContain('admin/withdrawal-detail');
  });
});

describe('the fields the withdrawal detail port keeps (#6402 Part 6)', () => {
  /**
   * A row that records every key the code under test reads from it. `then`
   * is the promise machinery asking whether the row a port resolves to is
   * itself a promise, not a field the detail reads.
   */
  function recording(row: Record<string, unknown>, read: Set<string>) {
    return new Proxy(row, {
      get(target, key, receiver) {
        if (typeof key === 'string' && key !== 'then') read.add(key);
        return Reflect.get(target, key, receiver) as unknown;
      },
      has(target, key) {
        if (typeof key === 'string') read.add(key);
        return Reflect.has(target, key);
      },
    });
  }

  const day = new Date('2026-11-14T05:00:00.000Z');
  const FULL = {
    _id: ID,
    user_id: '640206020000000000000001',
    parent_withdraw_id: null,
    market: 'TH',
    status: 'pending',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 100,
    amount_net: 97,
    createdAt: day,
    updatedAt: day,
    flagged: false,
    rejection_code: null,
    withdraw_mode: 'auto',
    payout_correction_fields: ['account_number'],
    payout_correction_expires_at: day,
  };
  /** A row with no `_id` or camel-case times, so each fallback is read too. */
  const FALLBACKS = {
    id: ID,
    user_id: '640206020000000000000001',
    created_at: day,
    updated_at: day,
  };

  it('keeps every field the service and adminV2WithdrawalDetail read', async () => {
    const read = new Set<string>();
    for (const row of [FULL, FALLBACKS]) {
      const service = new WithdrawalDetailService({
        findWithdrawal: async () =>
          recording({ ...row }, read) as unknown as WithdrawalDetailRow,
        findLiveCompanion: async () => ({ amount_total: 1 }),
      } as unknown as WithdrawalDetailPort);
      await service.getOne(ID, HQ_ACCESS);
    }
    const kept: readonly string[] = WITHDRAWAL_DETAIL_FIELDS;
    expect([...read].filter((key) => !kept.includes(key))).toEqual([]);
    expect([...read]).toEqual(
      expect.arrayContaining(['_id', 'id', 'created_at', 'updated_at']),
    );
  });
});
