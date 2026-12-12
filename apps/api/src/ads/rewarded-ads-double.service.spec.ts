import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoAdDoubleLedgerAdapter } from './ad-double-ledger.mongo.adapter';
import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { RewardedAdsDoubleService } from './rewarded-ads-double.service';
import {
  createFakeAdsStore,
  type FakeAdsStore,
} from './testing/fake-ads-store';

const USER = '64b000000000000000000001';
const NOW = new Date('2026-10-24T10:00:00.000Z');
const DAY = '2026-10-24';
const CHECKIN_KEY = `daily_checkin:${USER}:${DAY}`;

function setup() {
  const store = createFakeAdsStore(() => NOW);
  const service = new RewardedAdsDoubleService(
    new MongoAdDoubleLedgerAdapter(store.pointModel as never),
    new MongoRewardedAdPermitAdapter(store.permitModel as never),
  );
  return { store, service };
}

function seedCheckin(store: FakeAdsStore, point: number) {
  store.points.insert({
    user_id: new Types.ObjectId(USER),
    point,
    conversion_id: 0,
    type: 'add',
    action: 'daily_checkin',
    idempotency_key: CHECKIN_KEY,
  });
}

function consumePermit(
  store: FakeAdsStore,
  permitId: string,
  extra: object = {},
) {
  store.permits.docs.push({
    _id: new Types.ObjectId(),
    permit_id: permitId,
    user_id: new Types.ObjectId(USER),
    placement_id: 'daily_bonus',
    status: 'consumed',
    day_key: DAY,
    expires_at: NOW,
    ssv_transaction_id: `tx-${permitId}`,
    ...extra,
  });
}

const boostInput = (claimedToday: boolean, basePoints: number) => ({
  userId: new Types.ObjectId(USER),
  dayKey: DAY,
  claimedToday,
  basePoints,
});

describe('RewardedAdsDoubleService.dailyCheckinBoost (Daily Rewards card, contract D4)', () => {
  const previous = { ...process.env };

  beforeEach(() => {
    process.env.REWARDED_ADS_ENABLED = '1';
    process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
    delete process.env.REWARDED_ADS_DOUBLE_MAX_POINTS;
    delete process.env.REWARDED_ADS_DAILY_CAP;
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
    jest.restoreAllMocks();
  });

  it('is null (no boost on the card) unless both rewarded-ad switches are on', async () => {
    const { service } = setup();
    delete process.env.REWARDED_ADS_DOUBLE_ENABLED;
    await expect(
      service.dailyCheckinBoost(boostInput(true, 20)),
    ).resolves.toBeNull();
    process.env.REWARDED_ADS_DOUBLE_ENABLED = '1';
    process.env.REWARDED_ADS_ENABLED = '0';
    await expect(
      service.dailyCheckinBoost(boostInput(true, 20)),
    ).resolves.toBeNull();
  });

  it('is null when the max or the daily cap is misconfigured', async () => {
    const { service } = setup();
    process.env.REWARDED_ADS_DOUBLE_MAX_POINTS = '0';
    await expect(
      service.dailyCheckinBoost(boostInput(true, 20)),
    ).resolves.toBeNull();
    process.env.REWARDED_ADS_DOUBLE_MAX_POINTS = '50';
    process.env.REWARDED_ADS_DAILY_CAP = 'x';
    await expect(
      service.dailyCheckinBoost(boostInput(true, 20)),
    ).resolves.toBeNull();
  });

  it('previews the boost before the claim without offering it', async () => {
    const { service } = setup();
    await expect(
      service.dailyCheckinBoost(boostInput(false, 35)),
    ).resolves.toEqual({
      available: false,
      points: 15,
      claimed: false,
    });
  });

  it('offers the boost after the claim while ad slots remain', async () => {
    const { store, service } = setup();
    seedCheckin(store, 20);
    await expect(
      service.dailyCheckinBoost(boostInput(true, 20)),
    ).resolves.toEqual({
      available: true,
      points: 20,
      claimed: false,
    });
  });

  it("reports the boost claimed once today's check-in is doubled", async () => {
    const { store, service } = setup();
    seedCheckin(store, 20);
    store.points.insert({
      user_id: new Types.ObjectId(USER),
      point: 20,
      conversion_id: 0,
      type: 'add',
      action: 'daily_checkin_boost',
      idempotency_key: `ad_double:v1:${CHECKIN_KEY}`,
    });
    await expect(
      service.dailyCheckinBoost(boostInput(true, 20)),
    ).resolves.toEqual({
      available: false,
      points: 20,
      claimed: true,
    });
  });

  it("is neither claimed nor offered while the winning permit's points are not written: still landing, or refused (#9095)", async () => {
    const { store, service } = setup();
    seedCheckin(store, 20);
    consumePermit(store, 'double-1', {
      placement_id: 'double_reward',
      grant_source: 'daily_checkin',
      grant_key: CHECKIN_KEY,
    });
    // The founder's server-only rule (12 Dec 2026): claimed only once the
    // double's points are written, so a refused boost never reads as a win.
    await expect(
      service.dailyCheckinBoost(boostInput(true, 20)),
    ).resolves.toEqual({
      available: false,
      points: 20,
      claimed: false,
    });
  });

  it('withholds the boost once the shared daily ad cap is used up', async () => {
    process.env.REWARDED_ADS_DAILY_CAP = '2';
    const { store, service } = setup();
    seedCheckin(store, 20);
    consumePermit(store, 'bonus-1');
    consumePermit(store, 'bonus-2');
    await expect(
      service.dailyCheckinBoost(boostInput(true, 20)),
    ).resolves.toEqual({
      available: false,
      points: 20,
      claimed: false,
    });
  });

  it('offers nothing on a 50-point day', async () => {
    const { store, service } = setup();
    seedCheckin(store, 50);
    await expect(
      service.dailyCheckinBoost(boostInput(true, 50)),
    ).resolves.toEqual({
      available: false,
      points: 0,
      claimed: false,
    });
  });

  it('never fails the check-in status: a read error answers null and logs no member data', async () => {
    const { store, service } = setup();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    store.pointModel.findOne = (() => {
      throw new Error('mongo down');
    }) as never;
    await expect(
      service.dailyCheckinBoost(boostInput(true, 20)),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith('rewarded_ads_double_boost_unavailable');
  });
});
