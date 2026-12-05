import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { StoredMediaService } from 'src/media/stored-media.service';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { settleReferralClaim } from './referral-claim-settle';
import { MongoReferralAdapter } from './referral.mongo.adapter';
import { ReferralPort } from './referral.port';
import {
  INVITATION_SCAN_LIMIT,
  reconcileReferralAttribution,
} from './referral-reconcile';
import { ReferralClaim } from './schemas/referral-claim.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { UserAccountPort } from './user-account.port';
import { UserService } from './user.service';

/*
 * #6467 Part 5: the claim reads and the nightly job's invitation reads go
 * through ReferralPort when a caller hands one in, and through the MongoDB
 * adapter over the caller's own model, with the same command, when it does
 * not. The commands themselves are pinned on a real replica set in
 * `referral.port.contract.mongo.spec.ts`.
 */

const CLAIM = new Types.ObjectId('646705a00000000000000021');
const FRIEND = new Types.ObjectId('646705a00000000000000400');
const INVITER = new Types.ObjectId('646705a00000000000000500');
const NOW = new Date('2099-01-09T03:00:00.000Z');

/**
 * A lean query stand-in: every chained call is recorded, `exec` answers.
 * Typed `never` so it stands in for any of the helpers' query shapes.
 */
function query(name: string, calls: unknown[][], answer: unknown): never {
  const chain: Record<string, unknown> = {
    exec: async () => answer,
    then: (resolve: (value: unknown) => unknown) => resolve(answer),
  };
  for (const step of ['lean', 'limit', 'select', 'sort']) {
    chain[step] = (...args: unknown[]) => {
      calls.push([`${name}.${step}`, ...args]);
      return chain;
    };
  }
  return chain as never;
}

/** A model stand-in whose reads are recorded, or refused when unexpected. */
function readModel(name: string, calls: unknown[][], answer?: unknown) {
  const read =
    (method: string) =>
    (...args: unknown[]) => {
      if (answer === undefined) throw new Error(`Unexpected ${name}.${method}`);
      calls.push([`${name}.${method}`, ...args]);
      return query(name, calls, answer);
    };
  return {
    exists: read('exists'),
    find: read('find'),
    findOne: read('findOne'),
  };
}

describe('settleReferralClaim claim read wiring (#6467 Part 5)', () => {
  const pending = {
    _id: CLAIM,
    claimant_id: FRIEND,
    inviter_id: INVITER,
    status: 'pending',
  };
  const decline = {
    adminId: 'admin-p5',
    approve: false,
    claimId: CLAIM.toHexString(),
    now: NOW,
  };

  it('reads the claim through the port it is given, never the claim model', async () => {
    const calls: unknown[][] = [];
    const claimModel = {
      ...readModel('claims', calls),
      updateOne: async (...args: unknown[]) => {
        calls.push(['claims.updateOne', ...args]);
        return { matchedCount: 1 };
      },
    };
    const referrals = {
      findClaimById: async (id: Types.ObjectId) => {
        calls.push(['port.findClaimById', id]);
        return pending;
      },
    };
    await expect(
      settleReferralClaim(
        { claimModel, referrals, userModel: {} as never },
        decline,
      ),
    ).resolves.toEqual({ settled: true, status: 'rejected' });
    expect(calls.map(([what]) => what)).toEqual([
      'port.findClaimById',
      'claims.updateOne',
    ]);
    expect(calls[0][1]).toEqual(CLAIM);
  });

  it('falls back to the adapter over the claim model, with the same read', async () => {
    const calls: unknown[][] = [];
    const claimModel = {
      ...readModel('claims', calls, pending),
      updateOne: async (...args: unknown[]) => {
        calls.push(['claims.updateOne', ...args]);
        return { matchedCount: 1 };
      },
    };
    await expect(
      settleReferralClaim({ claimModel, userModel: {} as never }, decline),
    ).resolves.toEqual({ settled: true, status: 'rejected' });
    expect(calls.slice(0, 2)).toEqual([
      ['claims.findOne', { _id: CLAIM }],
      ['claims.lean'],
    ]);
    expect(calls[2][0]).toBe('claims.updateOne');
  });
});

describe('reconcileReferralAttribution visit read wiring (#6467 Part 5)', () => {
  const invitation = {
    _id: new Types.ObjectId('646705a00000000000000031'),
    converted_user_id: FRIEND,
    referral_code: 'P5CODE31',
  };
  const userModel = (calls: unknown[][]) => ({
    find: (...args: unknown[]) => {
      calls.push(['users.find', ...args]);
      return query('users', calls, [{ _id: FRIEND }]);
    },
    findById: () => {
      throw new Error('Unexpected users.findById');
    },
    updateOne: async () => {
      throw new Error('Unexpected users.updateOne');
    },
  });
  const deps = (calls: unknown[][]) => ({
    claimModel: {
      create: async () => {
        throw new Error('Unexpected claims.create');
      },
    },
    resolveCode: async () => null,
    userModel: userModel(calls),
  });

  it('reads the invitations and the visits through the port it is given, never the visit model', async () => {
    const calls: unknown[][] = [];
    const referrals = {
      findConvertedInvitationVisits: async (limit: number) => {
        calls.push(['port.findConvertedInvitationVisits', limit]);
        return [invitation];
      },
      findVisitsConvertedBy: async (userId: Types.ObjectId) => {
        calls.push(['port.findVisitsConvertedBy', userId]);
        return [];
      },
    };
    const summary = await reconcileReferralAttribution(
      {
        ...deps(calls),
        referrals,
        visitModel: readModel('visits', calls) as never,
      },
      { now: NOW },
    );
    expect(summary).toMatchObject({ examined: 1, invitationsScanned: 1 });
    expect(calls.map(([what]) => what)).toEqual([
      'port.findConvertedInvitationVisits',
      'users.find',
      'users.limit',
      'users.lean',
      'port.findVisitsConvertedBy',
    ]);
    expect(calls[0][1]).toBe(INVITATION_SCAN_LIMIT);
    expect(calls[4][1]).toEqual(FRIEND);
  });

  it('falls back to the adapter over the visit model, with the same reads', async () => {
    const calls: unknown[][] = [];
    const visitModel = {
      find: (...args: unknown[]) => {
        calls.push(['visits.find', ...args]);
        const filter = args[0] as Record<string, unknown>;
        return query(
          'visits',
          calls,
          'referral_code' in filter ? [invitation] : [],
        );
      },
    };
    const summary = await reconcileReferralAttribution(
      { ...deps(calls), visitModel },
      { now: NOW },
    );
    expect(summary).toMatchObject({ examined: 1, invitationsScanned: 1 });
    expect(
      calls.filter(([what]) => String(what).startsWith('visits.')),
    ).toEqual([
      [
        'visits.find',
        {
          converted_user_id: { $ne: null },
          referral_code: { $type: 'string', $gt: '' },
        },
      ],
      ['visits.limit', INVITATION_SCAN_LIMIT],
      ['visits.lean'],
      ['visits.find', { converted_user_id: FRIEND }],
      ['visits.lean'],
    ]);
  });
});

describe('UserService claim read wiring (#6467 Part 5)', () => {
  async function build(inject: boolean, calls: unknown[][]) {
    const port = {
      hasPendingClaimOn: async (claimantId: Types.ObjectId) => {
        calls.push(['port.hasPendingClaimOn', claimantId]);
        return true;
      },
      listApprovedClaimsOn: async (claimantId: Types.ObjectId) => {
        calls.push(['port.listApprovedClaimsOn', claimantId]);
        return [];
      },
      listReportsFiledBy: async (inviterId: Types.ObjectId, limit: number) => {
        calls.push(['port.listReportsFiledBy', inviterId, limit]);
        return [];
      },
    };
    return Test.createTestingModule({
      providers: [
        UserService,
        { provide: getModelToken(User.name), useValue: {} },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
        { provide: getModelToken(WithdrawMethod.name), useValue: {} },
        {
          provide: UserAccountPort,
          useValue: {
            findOneSelect: async () => ({ _id: FRIEND }),
          },
        },
        { provide: StoredMediaService, useValue: {} },
        { provide: GoGoPassAccountLifecycleService, useValue: {} },
        {
          provide: getModelToken(ReferralClaim.name),
          useValue: readModel('claims', calls, inject ? undefined : []),
        },
        ...(inject ? [{ provide: ReferralPort, useValue: port }] : []),
      ],
    }).compile();
  }

  async function readAll(service: UserService) {
    await service.fileReferralClaim({
      method: 'user_id',
      userId: INVITER.toHexString(),
      value: FRIEND.toHexString(),
    });
    await service.listReferralReports({ userId: INVITER.toHexString() });
    await (
      service as unknown as {
        referralRestsOnInviterWord(
          userId: Types.ObjectId,
          referrerId: Types.ObjectId,
        ): Promise<boolean>;
      }
    ).referralRestsOnInviterWord(FRIEND, INVITER);
  }

  it('reads the pending check, the reports and the claim history through the injected port, never the claim model', async () => {
    const calls: unknown[][] = [];
    const module = await build(true, calls);
    try {
      await readAll(module.get(UserService));
      expect(calls).toEqual([
        ['port.hasPendingClaimOn', FRIEND],
        ['port.listReportsFiledBy', INVITER, 50],
        ['port.listApprovedClaimsOn', FRIEND],
      ]);
    } finally {
      await module.close();
    }
  });

  it('falls back to the MongoDB adapter over the claim model, with the same reads', async () => {
    const calls: unknown[][] = [];
    const module = await build(false, calls);
    try {
      await readAll(module.get(UserService));
      expect(calls).toEqual([
        ['claims.exists', { claimant_id: FRIEND, status: 'pending' }],
        [
          'claims.find',
          {
            inviter_id: INVITER,
            named_by: { $in: ['email', 'phone', 'user_id'] },
          },
        ],
        ['claims.sort', { createdAt: -1 }],
        ['claims.limit', 50],
        ['claims.select', 'createdAt masked status'],
        ['claims.lean'],
        ['claims.find', { claimant_id: FRIEND, status: 'approved' }],
        ['claims.select', 'decided_by evidence inviter_id status'],
        ['claims.lean'],
      ]);
    } finally {
      await module.close();
    }
  });

  it('binds the adapter to the claim model', () => {
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MongoReferralAdapter),
    ).toEqual(
      expect.arrayContaining([
        { index: 2, param: getModelToken(ReferralClaim.name) },
      ]),
    );
  });
});
