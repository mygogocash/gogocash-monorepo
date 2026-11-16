import { Types } from 'mongoose';

import { DailyCheckinMemberDataService } from './daily-checkin-member-data.service';
import { MongoDailyCheckinAdapter } from './daily-checkin.mongo.adapter';
import { FakeCollection, fakeModel } from './testing/fake-mongo';

const MEMBER = '64b000000000000000000001';
const OTHER_MEMBER = '64b000000000000000000002';

// Production port: v2's Day-7 coupon is not ported, so the coupon fixtures
// and the coupon export/erasure assertions are left out.
function harness() {
  const checkins = new FakeCollection('daily_checkins');
  const service = new DailyCheckinMemberDataService(
    new MongoDailyCheckinAdapter(
      fakeModel(checkins) as never,
      fakeModel(
        new FakeCollection('daily_checkin_first_claim_fences'),
      ) as never,
    ),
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

  return { service, checkins, member, other };
}

describe('DailyCheckinMemberDataService', () => {
  it('exports only the member’s own rows, field by field', async () => {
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
    expect(JSON.stringify(exported)).not.toContain('daily_checkin:');
  });

  it('returns an empty section for an id that is not an ObjectId', async () => {
    const { service } = harness();
    await expect(service.gatherForUser('nope')).resolves.toEqual({
      dailyCheckins: [],
    });
  });

  it('erases the member’s check-ins and nobody else’s', async () => {
    const { service, checkins, member } = harness();
    await expect(service.purgeForUser(member)).resolves.toEqual({
      checkins: 2,
    });

    expect(checkins.committed({ user_id: member })).toHaveLength(0);
    expect(checkins.committed()).toHaveLength(1);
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
      new MongoDailyCheckinAdapter(
        failing as never,
        fakeModel(
          new FakeCollection('daily_checkin_first_claim_fences'),
        ) as never,
      ),
    );
    await expect(
      service.purgeForUser(new Types.ObjectId(MEMBER)),
    ).rejects.toThrow('store down');
  });
});
