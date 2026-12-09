import { Logger } from '@nestjs/common';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { Types } from 'mongoose';

import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { User } from 'src/user/schemas/user.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import { AdminModule } from '../admin.module';
import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';
import { audienceForOpsAlert } from 'src/ops-alert/ops-alert-audience';
import {
  MEMBER_MERGE_LATE_SWEEP_PORT_PROVIDER,
  MongoMemberMergeLateSweepAdapter,
} from './member-merge-late-sweep.mongo.adapter';
import { MemberMergeLateSweepPort } from './member-merge-late-sweep.port';
import { PostgresMemberMergeLateSweepAdapter } from './member-merge-late-sweep.postgres.adapter';
import { MemberMerge } from './schemas/member-merge.schema';
import {
  MEMBER_MERGE_LATE_SWEEP_ALERT,
  MemberMergeLateSweepCron,
} from './member-merge-late-sweep.cron';

/**
 * #4336 slice B2 review M1: the schedule around the late sweep. The sweep
 * itself, on a real replica set, is in
 * `member-merge-record-movers.mongo.integration.spec.ts`.
 */
const NOW = new Date('2026-11-06T05:00:00.000Z');
const KEPT = new Types.ObjectId('64c000000000000000000001');
const CLOSED = new Types.ObjectId('64c000000000000000000002');

function cron(
  options: { due?: boolean; sweepFails?: boolean; claimFails?: boolean } = {},
) {
  let handed = false;
  const findOneAndUpdate = jest.fn(async () => {
    if (options.claimFails) {
      throw new Error(`store down for ${CLOSED.toHexString()}`);
    }
    if (!options.due || handed) return null;
    handed = true;
    return {
      _id: new Types.ObjectId(),
      merge_id: 'merge-1',
      kept_user_id: KEPT,
      closed_user_id: CLOSED,
      late_sweep_attempts: 1,
    };
  });
  const updateOne = jest.fn(async () => ({ matchedCount: 1 }));
  const conversionsFind = jest.fn(() => ({
    toArray: async () => {
      if (options.sweepFails) {
        throw new Error(`store down for ${CLOSED.toHexString()}`);
      }
      return [];
    },
  }));
  const dispatch = jest.fn(async () => ({ status: 'sent' as const }));
  const adapter = new MongoMemberMergeLateSweepAdapter(
    { collection: { findOneAndUpdate, updateOne } } as never,
    {
      collection: {
        // The closed account still points at the kept one (L-P3).
        findOne: jest.fn(async (filter: { _id: Types.ObjectId }) =>
          filter._id.equals(CLOSED)
            ? { _id: CLOSED, merged_into_user_id: KEPT }
            : { _id: filter._id },
        ),
      },
    } as never,
    { collection: { find: conversionsFind } } as never,
    // #5862 X2: the late lines' collection; none to move here.
    {
      collection: { find: jest.fn(() => ({ toArray: async () => [] })) },
    } as never,
    { appendRequired: jest.fn(async () => undefined) } as never,
  );
  const instance = new MemberMergeLateSweepCron(adapter, { dispatch } as never);
  return { instance, findOneAndUpdate, updateOne, dispatch };
}

describe('member merge late sweep schedule (#4336 slice B2 review M1)', () => {
  const saved = {
    cron: process.env.CRON_ENABLED,
    merge: process.env.MEMBER_MERGE_ENABLED,
  };
  beforeEach(() => {
    delete process.env.CRON_ENABLED;
    process.env.MEMBER_MERGE_ENABLED = '1';
  });
  afterAll(() => {
    for (const [key, value] of [
      ['CRON_ENABLED', saved.cron],
      ['MEMBER_MERGE_ENABLED', saved.merge],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('does nothing on a stack that does not own the crons', async () => {
    process.env.CRON_ENABLED = 'false';
    const { instance, findOneAndUpdate } = cron({ due: true });
    await instance.run(NOW);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  // Founder decision, 6 Nov 2026 (money round 2 L4): the sweep does not
  // stop when merging is switched off.
  it.each([['0'], [undefined]])(
    'keeps sweeping while merging is switched off (MEMBER_MERGE_ENABLED=%s)',
    async (value) => {
      if (value === undefined) delete process.env.MEMBER_MERGE_ENABLED;
      else process.env.MEMBER_MERGE_ENABLED = value;
      const { instance, findOneAndUpdate, updateOne } = cron({ due: true });
      await instance.run(NOW);
      expect(findOneAndUpdate).toHaveBeenCalled();
      expect(updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ late_sweep_lease_token: expect.any(String) }),
        expect.objectContaining({
          $set: expect.objectContaining({ late_sweep_due: false }),
        }),
      );
    },
  );

  it('with no merge marked late_sweep_due it reads once and writes nothing', async () => {
    process.env.MEMBER_MERGE_ENABLED = '0';
    const { instance, findOneAndUpdate, updateOne, dispatch } = cron({
      due: false,
    });
    await instance.run(NOW);
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ late_sweep_due: true }),
      expect.anything(),
      expect.anything(),
    );
    expect(updateOne).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('sweeps a due record and sends no alert when it is clean', async () => {
    const { instance, findOneAndUpdate, updateOne, dispatch } = cron({
      due: true,
    });
    await instance.run(NOW);
    expect(findOneAndUpdate).toHaveBeenCalled();
    expect(updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ late_sweep_lease_token: expect.any(String) }),
      expect.objectContaining({
        $set: expect.objectContaining({ late_sweep_due: false }),
      }),
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('a failed sweep sends one ops alert a Bangkok day, with counts only', async () => {
    const { instance, dispatch } = cron({ due: true, sweepFails: true });
    await instance.run(NOW);
    expect(dispatch).toHaveBeenCalledWith({
      event: MEMBER_MERGE_LATE_SWEEP_ALERT,
      occurrenceId: 'member-merge-late-sweep:2026-11-06',
      vars: { count: '1', occurredAt: NOW.toISOString() },
      batchSize: 1,
    });
  });

  it('a run that cannot even claim a record alerts too, and never throws', async () => {
    const { instance, dispatch } = cron({ claimFails: true });
    await expect(instance.run(NOW)).resolves.toBeUndefined();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('logs the merge id and the error name only, never the message or a member id (privacy review L-P5)', async () => {
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      await cron({ due: true, sweepFails: true }).instance.run(NOW);
      await cron({ claimFails: true }).instance.run(NOW);
      expect(errors.mock.calls.map((call) => call[0])).toEqual([
        'member merge merge-1: late sweep attempt 1 failed (Error)',
        'member merge late sweep failed to run (Error)',
      ]);
      for (const call of errors.mock.calls) {
        expect(JSON.stringify(call)).not.toMatch(/store down|[0-9a-f]{24}/);
      }
    } finally {
      errors.mockRestore();
    }
  });

  it('the alert is a declared ops alert for Super Admins', () => {
    expect(OPS_ALERT_EVENT_KEYS).toContain(MEMBER_MERGE_LATE_SWEEP_ALERT);
    expect(audienceForOpsAlert(MEMBER_MERGE_LATE_SWEEP_ALERT)).toEqual([
      'superadmin',
    ]);
  });

  it('wires MemberMergeLateSweepPort in AdminModule without model tokens on the cron', async () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule) as
        unknown[] | undefined) ?? [];
    expect(imports).toContain(DataAccessModule);
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AdminModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(MEMBER_MERGE_LATE_SWEEP_PORT_PROVIDER);
    expect(providers).toContain(MemberMergeLateSweepCron);
    expect(
      Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MemberMergeLateSweepCron,
      ) ?? [],
    ).toEqual([]);

    const prevStore = process.env.DATA_STORE;
    const prevPgUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      const mongoMod = await Test.createTestingModule({
        providers: [
          MEMBER_MERGE_LATE_SWEEP_PORT_PROVIDER,
          { provide: getModelToken(MemberMerge.name), useValue: {} },
          { provide: getModelToken(User.name), useValue: {} },
          { provide: getModelToken(Conversion.name), useValue: {} },
          { provide: getModelToken(WalletAdjustment.name), useValue: {} },
          {
            provide: AdminActivityService,
            useValue: { appendRequired: jest.fn() },
          },
        ],
      }).compile();
      expect(mongoMod.get(MemberMergeLateSweepPort)).toBeInstanceOf(
        MongoMemberMergeLateSweepAdapter,
      );
      await mongoMod.close();

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://' +
        'user:placeholder@localhost:5432/test?sslmode=require';
      const pgMod = await Test.createTestingModule({
        providers: [
          MEMBER_MERGE_LATE_SWEEP_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
          {
            provide: AdminActivityService,
            useValue: { appendRequired: jest.fn() },
          },
        ],
      }).compile();
      expect(pgMod.get(MemberMergeLateSweepPort)).toBeInstanceOf(
        PostgresMemberMergeLateSweepAdapter,
      );
      await pgMod.close();

      await expect(
        Test.createTestingModule({
          providers: [
            MEMBER_MERGE_LATE_SWEEP_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
            {
              provide: AdminActivityService,
              useValue: { appendRequired: jest.fn() },
            },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevPgUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevPgUrl;
    }
  });
});
