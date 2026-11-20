import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { FavoriteOffer } from 'src/offer/schemas/favorite-offer.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminModule } from '../admin.module';
import {
  DASHBOARD_MEMBERS_PORT_PROVIDER,
  MongoDashboardMembersAdapter,
} from './dashboard-members.mongo.adapter';
import { DashboardMembersPort } from './dashboard-members.port';
import { DashboardService } from './dashboard.service';
import { FakeDashboardModel } from './testing/fake-dashboard-members-store';

/**
 * #6402 Part 10: the dashboard's member port is wired as production wires
 * it. `AdminModule` lists the provider, the service takes the port and no
 * longer injects the member models, and the adapter gets the model of its
 * own token: every token has its own stand-in, so a crossed `@InjectModel`
 * sends a read to the wrong stand-in and fails here.
 */
const MODELS = [User, UserMyCashback, Deeplink, Conversion, Point, Withdraw];

async function wired() {
  const standIns = Object.fromEntries(
    MODELS.map((model) => [model.name, new FakeDashboardModel()]),
  );
  const moduleRef = await Test.createTestingModule({
    providers: [
      DASHBOARD_MEMBERS_PORT_PROVIDER,
      ...MODELS.map((model) => ({
        provide: getModelToken(model.name),
        useValue: standIns[model.name],
      })),
    ],
  }).compile();
  return { port: moduleRef.get(DashboardMembersPort), standIns };
}

/** Each stand-in's calls, by model, for the models a read touched. */
const touched = (standIns: Record<string, FakeDashboardModel>) =>
  Object.entries(standIns)
    .filter(([, standIn]) => standIn.calls.length > 0)
    .map(([name, standIn]) => [name, standIn.calls.map((call) => call.method)]);

const WINDOW = {
  from: new Date('2026-11-10T05:00:00.000Z'),
  to: new Date('2026-11-20T05:00:00.000Z'),
};

describe("the dashboard member port's wiring (#6402 Part 10)", () => {
  it('lists the port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(DashboardService);
    expect(providers).toContain(DASHBOARD_MEMBERS_PORT_PROVIDER);
  });

  it('gives the service the port first, and no member model', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      DashboardService,
    ) as unknown[];
    expect(params[0]).toBe(DashboardMembersPort);
    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, DashboardService) ??
        []) as Array<{ index: number; param: unknown }>
    )
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.param);
    // The models Part 11 moves, the cache, and the optional Fee Structure.
    expect(declared).toEqual([
      getModelToken(Conversion.name),
      getModelToken(Withdraw.name),
      getModelToken(Quest.name),
      getModelToken(Deeplink.name),
      getModelToken(Offer.name),
      getModelToken(FavoriteOffer.name),
      getModelToken(Point.name),
      CACHE_MANAGER,
      getModelToken(FeeRate.name),
    ]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoDashboardMembersAdapter);
  });

  it.each([
    [
      'countMembers',
      (port: DashboardMembersPort) => port.countMembers(['TH']),
      User.name,
    ],
    [
      'countMembersForInsights',
      (port: DashboardMembersPort) => port.countMembersForInsights('all'),
      User.name,
    ],
    [
      'countMembersJoinedBy',
      (port: DashboardMembersPort) =>
        port.countMembersJoinedBy(WINDOW.to, 'all'),
      User.name,
    ],
    [
      'countMembersJoinedIn',
      (port: DashboardMembersPort) => port.countMembersJoinedIn(WINDOW, 'all'),
      User.name,
    ],
    [
      'countMembersWithNoJoinDate',
      (port: DashboardMembersPort) => port.countMembersWithNoJoinDate('all'),
      User.name,
    ],
    [
      'countMembersJoinedAfter',
      (port: DashboardMembersPort) =>
        port.countMembersJoinedAfter(WINDOW.to, 'all'),
      User.name,
    ],
    [
      'countMembersJoinedInPeriodBefore',
      (port: DashboardMembersPort) =>
        port.countMembersJoinedInPeriodBefore(WINDOW, 'all'),
      User.name,
    ],
    [
      'countMyCashbackAccounts',
      (port: DashboardMembersPort) => port.countMyCashbackAccounts(),
      UserMyCashback.name,
    ],
    [
      'countMyCashbackAccountsForInsights',
      (port: DashboardMembersPort) => port.countMyCashbackAccountsForInsights(),
      UserMyCashback.name,
    ],
    [
      'countMyCashbackAccountsJoinedBy',
      (port: DashboardMembersPort) =>
        port.countMyCashbackAccountsJoinedBy(WINDOW.to),
      UserMyCashback.name,
    ],
    [
      'countMyCashbackAccountsJoinedIn',
      (port: DashboardMembersPort) =>
        port.countMyCashbackAccountsJoinedIn(WINDOW),
      UserMyCashback.name,
    ],
  ])('%s counts on the %s model', async (_name, read, modelName) => {
    const { port, standIns } = await wired();
    await read(port);
    expect(touched(standIns)).toEqual([[modelName, ['countDocuments']]]);
  });

  it('reads the member mix from the User model', async () => {
    const { port, standIns } = await wired();
    await port.memberMix(WINDOW, 'all');
    expect(touched(standIns)).toEqual([[User.name, ['aggregate']]]);
  });

  it('reads the growth block from each of its five models', async () => {
    const { port, standIns } = await wired();
    await port.growthActivity({
      trailing30d: WINDOW,
      last7d: WINDOW,
      d30Cohort: WINDOW,
    });
    expect(touched(standIns)).toEqual([
      [User.name, ['countDocuments', 'distinct']],
      [Deeplink.name, ['distinct', 'distinct', 'distinct']],
      [Conversion.name, ['distinct', 'distinct', 'distinct']],
      [Point.name, ['distinct', 'distinct']],
      [Withdraw.name, ['distinct', 'distinct']],
    ]);
    // Each distinct reads the member id, the cohort the member's own id.
    expect(
      standIns[User.name].calls.find((call) => call.method === 'distinct')
        ?.args[0],
    ).toBe('_id');
    for (const name of [Deeplink.name, Conversion.name, Point.name]) {
      for (const call of standIns[name].calls) {
        expect([name, call.args[0]]).toEqual([name, 'user_id']);
      }
    }
    for (const call of standIns[Withdraw.name].calls) {
      expect(call.args[0]).toBe('user_id');
    }
  });

  it("answers each growth list from its own model's rows", async () => {
    const { port, standIns } = await wired();
    const inWindow = new Date('2026-11-15T05:00:00.000Z');
    const memberId = new Types.ObjectId('d10a00000000000000000001');
    const buyerId = new Types.ObjectId('d10a00000000000000000002');
    standIns[User.name].docs.push({ _id: memberId, createdAt: inWindow });
    standIns[UserMyCashback.name].docs.push({ _id: buyerId });
    standIns[Deeplink.name].docs.push({
      user_id: 'from-deeplinks',
      createdAt: inWindow,
      click_date: [inWindow],
    });
    standIns[Conversion.name].docs.push({
      user_id: buyerId,
      datetime_conversion: inWindow,
    });
    standIns[Point.name].docs.push({
      user_id: 'from-points',
      createdAt: inWindow,
    });
    standIns[Withdraw.name].docs.push({
      user_id: 'from-withdraws',
      createdAt: inWindow,
    });
    const active = [
      ['from-deeplinks'],
      [buyerId.toHexString()],
      ['from-points'],
      ['from-withdraws'],
    ];
    await expect(
      port.growthActivity({
        trailing30d: WINDOW,
        last7d: WINDOW,
        d30Cohort: WINDOW,
      }),
    ).resolves.toEqual({
      registeredMembers: 1,
      cohortMemberIds: [memberId.toHexString()],
      activeMemberIds30d: active,
      shopperMemberIds30d: [['from-deeplinks'], [buyerId.toHexString()]],
      activeMemberIds7d: active,
    });
  });
});
