import mongoose, { Connection, Types } from 'mongoose';

import { applyPostbackIntegrityQuarantine } from 'src/involve/postback-attribution';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoRewardsReadAdapter } from './rewards-read.mongo.adapter';
import { RewardsService } from './rewards.service';

/*
 * #4178: the Given by filter, the search box and the Given by list on a real
 * MongoDB: escaped text, the four searched fields, the geo scope before the
 * search, rows from both record shapes, and no email in the list.
 *
 * Lean CI skip, as the other *.mongo.spec.ts suites: set QA_LOCAL_MONGO_URI to
 * a loopback mongodb:// URI to run it.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

describeLocalMongo('Rewards history filters (local Mongo, #4178)', () => {
  const databaseName = `gogocash_reward_filters_${process.pid}_${Date.now()}`;
  const thMember = new Types.ObjectId();
  const vnMember = new Types.ObjectId();
  const adminA = new Types.ObjectId();
  const adminB = new Types.ObjectId();
  const adminC = new Types.ObjectId();
  const adminD = new Types.ObjectId();
  // Has no useradmins row: an admin whose account was deleted.
  const goneAdmin = new Types.ObjectId();
  const adminE = new Types.ObjectId();
  const GIVEN_AT = new Date('2026-10-14T03:00:00.000Z');
  let connection: Connection;
  let service: RewardsService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
      .asPromise();
    await connection.collection('users').insertMany([
      { _id: thMember, username: 'arun.w', market: 'TH' },
      { _id: vnMember, username: 'binh.t', market: 'VN' },
    ]);
    await connection.collection('useradmins').insertMany([
      {
        _id: adminA,
        username: 'ploy.k@gogocash.co',
        email: 'ploy.k@example.test',
      },
      { _id: adminB, username: 'somchai', email: 'somchai@example.test' },
      { _id: adminC, username: 'thu.n', email: 'thu.n@example.test' },
      { _id: adminD, username: 'mai.v', email: 'mai.v@example.test' },
      { _id: adminE, username: 'niran', email: 'niran@example.test' },
    ]);
    const credit = (fields: Record<string, unknown>) => ({
      type: 'credit',
      amount: 50,
      currency: 'THB',
      createdAt: GIVEN_AT,
      ...fields,
    });
    await connection.collection('walletadjustments').insertMany([
      credit({
        user_id: thMember,
        reason: 'Order not tracked',
        reference: 'Shopee #EXAMPLE123',
        reward_kind: 'compensation',
        admin_id: adminA.toHexString(),
        admin_name: 'ploy.k',
      }),
      credit({
        user_id: vnMember,
        reason: 'Giveaway',
        admin_id: adminC.toHexString(),
        admin_name: 'thu.n',
      }),
      // Regex characters in a reason match themselves (#4178 review L5).
      credit({
        user_id: thMember,
        reason: 'Promo (A+B)',
        admin_id: adminA.toHexString(),
        admin_name: 'ploy.k',
      }),
      // Rewards from a deleted admin and from an actor that is not an admin
      // ID: listed, but never in the Given by list (#4178 review L5).
      credit({
        user_id: thMember,
        reason: 'Credit by a deleted admin',
        admin_id: goneAdmin.toHexString(),
        admin_name: 'gone.a',
      }),
      credit({
        user_id: thMember,
        reason: 'Imported credit',
        admin_id: 'system:import',
        admin_name: 'Import',
      }),
      // Not rewards: a debit and a partner restore line.
      {
        type: 'debit',
        user_id: thMember,
        amount: 5,
        reason: 'Fix (EXAMPLE123)',
        admin_id: adminA.toHexString(),
        admin_name: 'ploy.k',
        createdAt: GIVEN_AT,
      },
      credit({
        user_id: thMember,
        reason: 'EXAMPLE123 restore',
        partner_reversal: { kind: 'restore' },
        admin_id: 'system:partner-reversal',
        admin_name: 'Partner reversal',
      }),
    ]);
    await connection.collection('conversions').insertMany([
      {
        offer_name: 'reward_conversion_quest',
        user_id: thMember,
        adv_sub1: 'Quest 202609 winner',
        adv_sub3: 'quest-1',
        payout: 46.36,
        currency: 'THB',
        datetime_conversion: new Date('2026-09-05T00:00:00.000Z'),
        reward_idempotency_actor_id: adminB.toHexString(),
      },
      // A legacy quest payout kept no admin ID.
      {
        offer_name: 'reward_conversion_quest',
        user_id: thMember,
        adv_sub1: '2026-08-01 - 2026-08-31',
        payout: 20,
        currency: 'THB',
        datetime_conversion: new Date('2026-09-01T00:00:00.000Z'),
      },
      // Given to a VN member by a separate admin: a TH list must not show them.
      {
        offer_name: 'reward_conversion_quest',
        user_id: vnMember,
        adv_sub1: 'Quest VN winner',
        adv_sub3: 'quest-2',
        payout: 10,
        currency: 'THB',
        datetime_conversion: new Date('2026-09-06T00:00:00.000Z'),
        reward_idempotency_actor_id: adminD.toHexString(),
      },
      // An old Create Reward kept no member (#4178 review L5).
      {
        offer_name: 'reward_conversion_quest',
        adv_sub1: 'Orphan prize',
        adv_sub3: '',
        payout: 1,
        currency: 'THB',
        datetime_conversion: new Date('2026-09-08T00:00:00.000Z'),
        reward_idempotency_actor_id: adminE.toHexString(),
      },
      // A postback that names the reward is quarantined and keeps the name:
      // never listed (#4177 review L1).
      applyPostbackIntegrityQuarantine({
        offer_name: 'reward_conversion_quest',
        conversion_status: 'approved',
        user_id: thMember,
        adv_sub1: 'Forged quest prize',
        adv_sub3: 'quest-9',
        payout: 700,
        currency: 'THB',
        datetime_conversion: new Date('2026-09-07T00:00:00.000Z'),
      }),
    ]);
    // The shape Mongoose's Model.aggregate gives: an object with exec().
    const onCollection = (name: string) => ({
      aggregate: (pipeline: unknown[], options?: unknown) => ({
        exec: () =>
          connection
            .collection(name)
            .aggregate(pipeline as never[], options as never)
            .toArray(),
      }),
    });
    service = new RewardsService(
      new MongoRewardsReadAdapter(
        onCollection('walletadjustments') as never,
        { findById: jest.fn() } as never,
      ),
      {
        actorLabelsFor: jest.fn(async () => new Map<string, string>()),
      } as never,
    );
  });

  afterAll(async () => {
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  });

  const reasons = (result: { data: { reason: string | null }[] }) =>
    result.data.map((row) => row.reason).sort();
  const TH_REASONS = [
    '2026-08-01 - 2026-08-31',
    'Credit by a deleted admin',
    'Imported credit',
    'Order not tracked',
    'Promo (A+B)',
    'Quest 202609 winner',
  ];

  it('finds a reference ignoring case, among reward rows only', async () => {
    const result = await service.listHistory({ q: 'example123' });
    expect(reasons(result)).toEqual(['Order not tracked']);
  });

  it('finds a member by username and by part of the member ID', async () => {
    const byName = await service.listHistory({ q: 'ARUN' });
    const byId = await service.listHistory({
      q: thMember.toHexString().slice(-8).toUpperCase(),
    });
    expect(reasons(byName)).toEqual(TH_REASONS);
    expect(reasons(byId)).toEqual(TH_REASONS);
  });

  it('treats regex characters as text', async () => {
    // Each one matches itself, ignoring case (#4178 review L5).
    const byParen = await service.listHistory({ q: '(' });
    const byGroup = await service.listHistory({ q: '(a+b)' });
    expect(reasons(byParen)).toEqual(['Promo (A+B)']);
    expect(reasons(byGroup)).toEqual(['Promo (A+B)']);
    await expect(service.listHistory({ q: '.*' })).resolves.toMatchObject({
      data: [],
    });
  });

  it("never finds a member outside a country admin's markets, not even by the whole member ID", async () => {
    await expect(
      service.listHistory({ q: vnMember.toHexString() }, TH_ACCESS),
    ).resolves.toMatchObject({ data: [], meta: { total: 0 } });
    const hq = await service.listHistory({ q: vnMember.toHexString() });
    expect(reasons(hq)).toEqual(['Giveaway', 'Quest VN winner']);
  });

  it('given_by keeps the rewards of one admin, from both record shapes', async () => {
    const byB = await service.listHistory({ given_by: adminB.toHexString() });
    expect(reasons(byB)).toEqual(['Quest 202609 winner']);
    const byA = await service.listHistory({
      given_by: adminA.toHexString(),
      q: 'shopee',
    });
    expect(reasons(byA)).toEqual(['Order not tracked']);
  });

  it('keeps a reward with no member in head office and TH, and leaves it out of VN (#4178 review L5)', async () => {
    const hq = await service.listHistory({ q: 'orphan' });
    const th = await service.listHistory({ q: 'orphan' }, TH_ACCESS);
    const vn = await service.listHistory({ q: 'orphan' }, VN_ACCESS);
    expect(reasons(hq)).toEqual(['Orphan prize']);
    expect(reasons(th)).toEqual(['Orphan prize']);
    expect(vn).toMatchObject({ data: [], meta: { total: 0 } });
    const byE = await service.listHistory({
      given_by: adminE.toHexString(),
    });
    expect(reasons(byE)).toEqual(['Orphan prize']);
    await expect(
      service.listHistory({ given_by: adminE.toHexString() }, VN_ACCESS),
    ).resolves.toMatchObject({ data: [], meta: { total: 0 } });
  });

  it('leaves out a reward-named conversion the postback guard quarantined (#4177 review L1)', async () => {
    const all = await service.listHistory({});
    expect(all.meta.total).toBe(9);
    expect(reasons(all)).toEqual([
      '2026-08-01 - 2026-08-31',
      'Credit by a deleted admin',
      'Giveaway',
      'Imported credit',
      'Order not tracked',
      'Orphan prize',
      'Promo (A+B)',
      'Quest 202609 winner',
      'Quest VN winner',
    ]);
    const th = await service.listHistory({}, TH_ACCESS);
    expect(reasons(th)).toEqual([...TH_REASONS, 'Orphan prize'].sort());
  });

  it('lists the admins who gave rewards by username, never an email, in scope', async () => {
    await expect(service.listGivers()).resolves.toEqual({
      data: [
        { id: adminD.toHexString(), name: 'mai.v' },
        { id: adminE.toHexString(), name: 'niran' },
        { id: adminA.toHexString(), name: 'ploy.k' },
        { id: adminB.toHexString(), name: 'somchai' },
        { id: adminC.toHexString(), name: 'thu.n' },
      ],
    });
    await expect(service.listGivers(TH_ACCESS)).resolves.toEqual({
      data: [
        { id: adminE.toHexString(), name: 'niran' },
        { id: adminA.toHexString(), name: 'ploy.k' },
        { id: adminB.toHexString(), name: 'somchai' },
      ],
    });
    await expect(service.listGivers(VN_ACCESS)).resolves.toEqual({
      data: [
        { id: adminD.toHexString(), name: 'mai.v' },
        { id: adminC.toHexString(), name: 'thu.n' },
      ],
    });
  });

  it('never lists a deleted admin or an actor that is not an admin ID as a giver', async () => {
    const hq = await service.listGivers();
    const th = await service.listGivers(TH_ACCESS);
    for (const { data } of [hq, th]) {
      const ids = data.map((giver) => giver.id);
      expect(ids).not.toContain(goneAdmin.toHexString());
      expect(ids).not.toContain('system:import');
    }
  });
});
