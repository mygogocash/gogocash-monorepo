import { Types } from 'mongoose';

import { DailyCheckinMemberDataService } from './daily-checkin-member-data.service';
import { FakeCollection, fakeModel } from './testing/fake-mongo';

const MEMBER = '64b000000000000000000001';
const OTHER_MEMBER = '64b000000000000000000002';

function harness() {
  const checkins = new FakeCollection('daily_checkins');
  const coupons = new FakeCollection('withdraw_fee_coupons');
  const service = new DailyCheckinMemberDataService(
    fakeModel(checkins) as never,
    fakeModel(coupons) as never,
  );
  const member = new Types.ObjectId(MEMBER);
  const other = new Types.ObjectId(OTHER_MEMBER);

  for (const [userId, dayKey] of [
    [member, '2026-09-01'],
    [member, '2026-09-02'],
    [other, '2026-09-01'],
  ] as const) {
    checkins.insert({
      user_id: userId,
      day_key: dayKey,
      cycle_id: '2026-09-01',
      cycle_day: dayKey === '2026-09-01' ? 1 : 2,
      streak_length: dayKey === '2026-09-01' ? 1 : 2,
      points: dayKey === '2026-09-01' ? 5 : 10,
      schedule_version: '5-10-15-20-25-35-50',
      point_idempotency_key: `daily_checkin:${String(userId)}:${dayKey}`,
    });
  }

  const couponBase = {
    name: 'Free withdrawal (Daily Rewards)',
    discount_mode: 'waive',
    currency: 'THB',
    quantity: 1,
    start_at: new Date('2026-09-07T05:00:00Z'),
    end_at: new Date('2026-10-07T16:59:59.999Z'),
    source: 'daily_checkin',
  };
  coupons.insert({
    ...couponBase,
    code: 'FREEWDAAAAAAAAAA',
    quantity_used: 0,
    assigned_user_id: member,
    source_key: `daily_checkin:${MEMBER}:2026-09-01`,
  });
  coupons.insert({
    ...couponBase,
    code: 'FREEWDBBBBBBBBBB',
    quantity_used: 1,
    assigned_user_id: member,
    source_key: `daily_checkin:${MEMBER}:2026-08-01`,
  });
  coupons.insert({
    ...couponBase,
    code: 'FREEWDCCCCCCCCCC',
    quantity_used: 0,
    assigned_user_id: other,
    source_key: `daily_checkin:${OTHER_MEMBER}:2026-09-01`,
  });
  // Admin-authored coupon: no owner, never touched by a member purge.
  coupons.insert({
    ...couponBase,
    code: 'ADMINPROMO',
    quantity_used: 0,
    source: undefined,
    quantity: 100,
  });

  return { service, checkins, coupons, member, other };
}

describe('DailyCheckinMemberDataService', () => {
  it('exports only the member’s own rows, field by field, and never a coupon code', async () => {
    const { service } = harness();
    const exported = await service.gatherForUser(MEMBER);

    expect(exported.dailyCheckins).toHaveLength(2);
    expect(Object.keys(exported.dailyCheckins[0]).sort()).toEqual(
      [
        'createdAt',
        'cycleDay',
        'dayKey',
        'points',
        'scheduleVersion',
        'streakLength',
      ].sort(),
    );
    expect(exported.dailyCheckins.map((row) => row.dayKey)).toEqual([
      '2026-09-01',
      '2026-09-02',
    ]);

    expect(exported.dailyCheckinCoupons).toHaveLength(2);
    for (const coupon of exported.dailyCheckinCoupons) {
      expect(Object.keys(coupon).sort()).toEqual(
        ['createdAt', 'currency', 'discountMode', 'expiresAt', 'used'].sort(),
      );
    }
    expect(JSON.stringify(exported)).not.toMatch(/FREEWD|ADMINPROMO/);
    expect(JSON.stringify(exported)).not.toContain('daily_checkin:');
  });

  it('returns empty sections for an id that is not an ObjectId', async () => {
    const { service } = harness();
    await expect(service.gatherForUser('nope')).resolves.toEqual({
      dailyCheckins: [],
      dailyCheckinCoupons: [],
    });
  });

  it('erases the member’s check-ins and unused coupons, keeping redeemed coupons for the withdraw ledger', async () => {
    const { service, checkins, coupons, member } = harness();
    await expect(service.purgeForUser(member)).resolves.toEqual({
      checkins: 2,
      coupons: 1,
    });

    expect(checkins.committed({ user_id: member })).toHaveLength(0);
    expect(checkins.committed()).toHaveLength(1);
    expect(
      coupons
        .committed()
        .map((row) => row.code)
        .sort(),
    ).toEqual(['ADMINPROMO', 'FREEWDBBBBBBBBBB', 'FREEWDCCCCCCCCCC'].sort());
  });

  it('propagates store errors so the purge retries the account next run', async () => {
    const checkins = new FakeCollection('daily_checkins');
    const model = fakeModel(checkins);
    const failing = {
      ...model,
      deleteMany: () => ({
        exec: () => Promise.reject(new Error('store down')),
        then: (_ok: unknown, fail: (e: unknown) => unknown) =>
          Promise.reject(new Error('store down')).catch(fail),
      }),
    };
    const service = new DailyCheckinMemberDataService(
      failing as never,
      fakeModel(new FakeCollection('withdraw_fee_coupons')) as never,
    );
    await expect(
      service.purgeForUser(new Types.ObjectId(MEMBER)),
    ).rejects.toThrow('store down');
  });
});
