import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  MemberActivityPort,
  type MemberActivityEventQuery,
  type MemberActivityEventRow,
  type MemberActivityFeeRate,
  type MyCashbackAccountRow,
} from './member-activity.port';
import { MemberActivityService } from './member-activity.service';
import { MEMBER_ACTIVITY_CORE_TYPES } from './member-activity.types';

/**
 * #6402 Part 7: `MemberActivityService` on a stub `MemberActivityPort`: what
 * it asks the port for and when. The rows it is answered with are the
 * contract's; here the port answers none and logs every call.
 */
const MEMBER_HEX = 'a70100000000000000000001';

class LoggingPort extends MemberActivityPort {
  readonly calls: Array<[string, ...unknown[]]> = [];
  fee: MemberActivityFeeRate | null = { system: 10, max_cap: 400 };

  async findMyCashbackAccount(
    id: string,
  ): Promise<MyCashbackAccountRow | null> {
    this.calls.push(['findMyCashbackAccount', id]);
    return null;
  }
  async firstFeeRate(): Promise<MemberActivityFeeRate | null> {
    this.calls.push(['firstFeeRate']);
    return this.fee;
  }
  async eventRows(
    query: MemberActivityEventQuery,
    limit: number,
    fee: MemberActivityFeeRate | null,
  ): Promise<MemberActivityEventRow[]> {
    this.calls.push(['eventRows', query, limit, fee]);
    return [];
  }
  async countEvents(query: MemberActivityEventQuery): Promise<number> {
    this.calls.push(['countEvents', query]);
    return 0;
  }
}

function setup(market = 'TH') {
  const port = new LoggingPort();
  const users = {
    findActivityMemberById: async (id: string) =>
      id === MEMBER_HEX
        ? { _id: new Types.ObjectId(MEMBER_HEX), market }
        : null,
    findActivityMemberByMyCashbackId: async () => null,
  };
  const billingData = {
    activityEventsForMember: jest.fn(async () => ({ rows: [], total: 0 })),
  };
  const service = new MemberActivityService(
    port,
    billingData as never,
    {} as never,
    {} as never,
    users as never,
  );
  return { port, billingData, service };
}

const VN_ADMIN: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
} as AdminGeoAccess;

describe('MemberActivityService on its port (#6402 Part 7)', () => {
  it('reads the fee rate once, before the reads, when a purchase type is wanted', async () => {
    const { port, service } = setup();
    await service.list(MEMBER_HEX, { type: ['wallet_credit', 'reward'] });
    expect(port.calls.map(([method]) => method)).toEqual([
      'firstFeeRate',
      'eventRows',
      'countEvents',
      'eventRows',
      'countEvents',
    ]);
  });

  it('never reads the fee rate when no purchase type is wanted, and hands the reads no fee', async () => {
    const { port, service } = setup();
    await service.list(MEMBER_HEX, {
      type: ['withdrawal_paid', 'invite_joined'],
    });
    expect(port.calls.map(([method]) => method)).not.toContain('firstFeeRate');
    const fees = port.calls
      .filter(([method]) => method === 'eventRows')
      .map((call) => call[3]);
    expect(fees).toEqual([null, null]);
  });

  it("asks for every type in the timeline's order, each read before its count, with page times limit rows and the fee it read", async () => {
    const { port, service } = setup();
    await service.list(MEMBER_HEX, { page: 3, limit: 4 });
    const reads = port.calls.filter(([method]) => method !== 'firstFeeRate');
    expect(
      reads.map(
        ([method, query]) =>
          `${method}:${(query as MemberActivityEventQuery).type}`,
      ),
    ).toEqual(
      MEMBER_ACTIVITY_CORE_TYPES.flatMap((type) => [
        `eventRows:${type}`,
        `countEvents:${type}`,
      ]),
    );
    for (const [method, , limit, fee] of reads) {
      if (method === 'eventRows') {
        expect(limit).toBe(12);
        expect(fee).toEqual({ system: 10, max_cap: 400 });
      }
    }
  });

  it("asks with the member id in lower case, the Bangkok day range and the admin's markets", async () => {
    const { port, service } = setup('VN');
    await service.list(
      MEMBER_HEX.toUpperCase(),
      { type: ['invite_joined'], from: '2026-11-10', to: '2026-11-10' },
      VN_ADMIN,
    );
    const [, query] = port.calls.find(([method]) => method === 'countEvents')!;
    expect(query).toEqual({
      type: 'invite_joined',
      memberId: MEMBER_HEX,
      start: new Date('2026-11-09T17:00:00.000Z'),
      endExclusive: new Date('2026-11-10T17:00:00.000Z'),
      search: '',
      countrySet: ['VN'],
    });
  });

  it('drops the search for a type whose fixed title holds it, and passes it on to every other type', async () => {
    const { port, service } = setup();
    await service.list(MEMBER_HEX, {
      search: '  Withdrawal ',
      type: ['withdrawal_paid', 'cashback_tracked', 'invite_reward'],
    });
    const searches = port.calls
      .filter(([method]) => method === 'countEvents')
      .map(([, query]) => [
        (query as MemberActivityEventQuery).type,
        (query as MemberActivityEventQuery).search,
      ]);
    expect(searches).toEqual([
      ['withdrawal_paid', ''],
      ['cashback_tracked', 'Withdrawal'],
      ['invite_reward', 'Withdrawal'],
    ]);
  });

  it('looks the id up as a MyCashback account, in lower case, only when no member has it', async () => {
    const { port, service } = setup();
    const other = 'A7090000000000000000000F';
    await expect(service.list(other, {}, HQ_ACCESS)).rejects.toThrow(
      'User not found',
    );
    expect(port.calls).toEqual([
      ['findMyCashbackAccount', other.toLowerCase()],
    ]);
    port.calls.length = 0;
    await service.list(MEMBER_HEX, { type: ['points_earned'] });
    expect(port.calls.map(([method]) => method)).not.toContain(
      'findMyCashbackAccount',
    );
  });

  it('asks GoGoPassBillingMemberDataService once for all requested GoGoPass billing types and skips core port when only billing types are wanted (#4069 S1d)', async () => {
    const { port, billingData, service } = setup();
    await service.list(MEMBER_HEX, {
      type: ['gogopass_initial', 'gogopass_refund'],
      from: '2026-10-01',
      to: '2026-10-31',
      search: 'App Store',
      page: 2,
      limit: 10,
    });
    expect(port.calls).toEqual([]);
    expect(billingData.activityEventsForMember).toHaveBeenCalledTimes(1);
    expect(billingData.activityEventsForMember).toHaveBeenCalledWith(
      new Types.ObjectId(MEMBER_HEX),
      {
        eventTypes: ['initial', 'refund'],
        start: new Date('2026-09-30T17:00:00.000Z'),
        endExclusive: new Date('2026-10-31T17:00:00.000Z'),
        search: 'App Store',
        mappedStoreTokens: [
          'app_store',
          'mac_app_store',
          'play_store',
          'stripe',
          'promotional',
          'amazon',
          'rc_billing',
        ],
        storeTokensMatchingSearch: ['app_store', 'mac_app_store'],
        limit: 20,
      },
    );
  });

  it('passes matchTrialStart when searching for GoGoPass trial started (#4069 S1d)', async () => {
    const { billingData, service } = setup();
    await service.list(MEMBER_HEX, {
      type: ['gogopass_initial', 'gogopass_renewal'],
      search: 'trial started',
    });
    expect(billingData.activityEventsForMember).toHaveBeenCalledWith(
      new Types.ObjectId(MEMBER_HEX),
      expect.objectContaining({
        eventTypes: ['initial', 'renewal'],
        search: 'trial started',
        matchTrialStart: true,
      }),
    );
  });

  it('refuses out-of-scope country admin before querying GoGoPass billing (#4069 S1d)', async () => {
    const { billingData, service } = setup('TH');
    await expect(
      service.list(MEMBER_HEX, { type: ['gogopass_renewal'] }, VN_ADMIN),
    ).rejects.toThrow();
    expect(billingData.activityEventsForMember).not.toHaveBeenCalled();
  });

  it('does not query GoGoPass billing when only non-billing types are requested (#4069 S1d)', async () => {
    const { billingData, service } = setup();
    await service.list(MEMBER_HEX, { type: ['withdrawal_paid'] });
    expect(billingData.activityEventsForMember).not.toHaveBeenCalled();
  });
});
