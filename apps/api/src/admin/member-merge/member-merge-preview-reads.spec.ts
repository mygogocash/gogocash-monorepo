import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { MembershipTier } from '../membership/schemas/membership-tier.schema';
import { Membership } from '../membership/schemas/membership.schema';
import { bangkokRewardPeriods } from '../rewards/rewards-summary';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { MemberMergePreviewService } from './member-merge-preview.service';
import { MEMBER_MERGE_PORT_PROVIDER } from './member-merge.mongo.adapter';
import { MemberMergePort } from './member-merge.port';
import {
  FIXTURE_NOW,
  IDS,
  memberMergeStore,
  userRow,
  type MemberMergeStore,
} from './testing/fake-member-merge-store';

/**
 * #6405 Part 6a: `MemberMergePreviewService` reads the compare sheet only
 * through `MemberMergePort`. The port is the real Mongo adapter over the
 * in-memory collections (`fake-member-merge-store.ts`), so the sheet the
 * service builds is the one main builds; each spy below lets the call
 * through unless a case makes it fail.
 *
 * What this pins on the service side of the port: which id each read gets
 * (the lower-case hex the port takes), which fields `findMember` asks for at
 * each step, the Bangkok month bounds of the point read, and that a failing
 * read rejects the preview with the store's own error, never a default.
 */

const ALICE = IDS.alice.toHexString();
const BEN = IDS.ben.toHexString();
const NOK = IDS.nok.toHexString();
const LINH = IDS.linh.toHexString();
const TIER_BASIC = IDS.tierBasic.toHexString();
const ADMIN_KRIT = IDS.adminKrit.toHexString();

type PortMethod = keyof MemberMergePort;

async function makeService(store: MemberMergeStore) {
  const moduleRef = await Test.createTestingModule({
    providers: [
      MemberMergePreviewService,
      MEMBER_MERGE_PORT_PROVIDER,
      { provide: getModelToken(User.name), useValue: store.users },
      { provide: getModelToken(Withdraw.name), useValue: store.withdraws },
      {
        provide: getModelToken(WithdrawMethod.name),
        useValue: store.withdrawMethods,
      },
      { provide: getModelToken(Conversion.name), useValue: store.conversions },
      { provide: getModelToken(Point.name), useValue: store.points },
      { provide: getModelToken(Membership.name), useValue: store.memberships },
      { provide: getModelToken(MembershipTier.name), useValue: store.tiers },
      { provide: getModelToken(UserAdmin.name), useValue: store.admins },
      { provide: WithdrawService, useValue: store.withdrawService },
    ],
  }).compile();
  return {
    service: moduleRef.get(MemberMergePreviewService),
    port: moduleRef.get(MemberMergePort),
  };
}

const SAVED_SWITCH = process.env.MEMBER_MERGE_ENABLED;

beforeEach(() => {
  process.env.MEMBER_MERGE_ENABLED = '1';
});

afterAll(() => {
  if (SAVED_SWITCH === undefined) delete process.env.MEMBER_MERGE_ENABLED;
  else process.env.MEMBER_MERGE_ENABLED = SAVED_SWITCH;
});

describe('MemberMergePreviewService reads through MemberMergePort (#6405 Part 6a)', () => {
  let store: MemberMergeStore;
  let service: MemberMergePreviewService;
  let port: MemberMergePort;
  const spies = new Map<PortMethod, jest.SpyInstance>();
  const originals = new Map<PortMethod, (...args: unknown[]) => unknown>();
  const METHODS: PortMethod[] = [
    'findMember',
    'countConversions',
    'countInvitedFriends',
    'withdrawalStatuses',
    'countPayoutMethods',
    'pointMovements',
    'memberships',
    'membershipTierName',
    'adminUsername',
  ];

  beforeEach(async () => {
    store = memberMergeStore();
    ({ service, port } = await makeService(store));
    spies.clear();
    originals.clear();
    for (const method of METHODS) {
      const real = port[method] as (...args: unknown[]) => unknown;
      originals.set(method, real.bind(port));
      spies.set(method, jest.spyOn(port, method));
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const spy = (method: PortMethod): jest.SpyInstance => {
    const found = spies.get(method);
    if (!found) throw new Error(`no spy on ${method}`);
    return found;
  };
  const preview = (userId: string, otherUserId: string) =>
    service.preview(userId, otherUserId, HQ_ACCESS, FIXTURE_NOW);

  it('reads each member by its lower-case hex id: scope fields first, then the facts', async () => {
    await preview(ALICE.toUpperCase(), BEN);
    expect(spy('findMember').mock.calls).toEqual([
      [ALICE, 'scope'],
      [BEN, 'scope'],
      [ALICE, 'facts'],
      [BEN, 'facts'],
    ]);
  });

  it('hands every per-member read the member hex id, once per member', async () => {
    await preview(ALICE, BEN);
    for (const method of [
      'countConversions',
      'countInvitedFriends',
      'withdrawalStatuses',
      'countPayoutMethods',
      'memberships',
    ] as const) {
      expect({ method, calls: spy(method).mock.calls }).toEqual({
        method,
        calls: [[ALICE], [BEN]],
      });
    }
  });

  it('reads the points of this Bangkok month: from its start to the next month start', async () => {
    const { monthStart, nextMonthStart } = bangkokRewardPeriods(FIXTURE_NOW);
    await preview(ALICE, BEN);
    expect(spy('pointMovements').mock.calls).toEqual([
      [ALICE, monthStart, nextMonthStart],
      [BEN, monthStart, nextMonthStart],
    ]);
  });

  it('reads the tier name by the tier hex id of the chosen membership row', async () => {
    await preview(ALICE, BEN);
    expect(spy('membershipTierName').mock.calls).toEqual([[TIER_BASIC]]);
  });

  it('reads the admin who froze a wallet by the hex id stored on the freeze', async () => {
    userRow(store, IDS.nok).wallet_frozen_by = ADMIN_KRIT.toUpperCase();
    const sheet = await preview(ALICE, NOK);
    expect(spy('adminUsername').mock.calls).toEqual([[ADMIN_KRIT]]);
    expect(sheet.other.walletFrozenBy).toBe('krit.n');
  });

  it('reads the kept account of a closed account with the kept_name fields only', async () => {
    userRow(store, IDS.nok).merged_into_user_id = IDS.linh;
    await preview(ALICE, NOK);
    expect(spy('findMember').mock.calls.filter(([id]) => id === LINH)).toEqual([
      [LINH, 'kept_name'],
    ]);
  });

  describe('a failing read rejects the preview with the store error, never a default', () => {
    const failWhen = (
      method: PortMethod,
      when: (args: unknown[]) => boolean,
    ): Error => {
      const boom = new Error(`store down: ${method}`);
      const real = originals.get(method);
      if (!real) throw new Error(`no original for ${method}`);
      spy(method).mockImplementation((...args: unknown[]) =>
        when(args) ? Promise.reject(boom) : real(...args),
      );
      return boom;
    };

    it.each<[string, PortMethod, (args: unknown[]) => boolean, () => void]>([
      [
        'the scope read of the other member',
        'findMember',
        ([id, fields]) => id === BEN && fields === 'scope',
        () => undefined,
      ],
      [
        'the facts read of the member',
        'findMember',
        ([id, fields]) => id === ALICE && fields === 'facts',
        () => undefined,
      ],
      [
        'the kept account read',
        'findMember',
        ([, fields]) => fields === 'kept_name',
        () => {
          userRow(store, IDS.ben).merged_into_user_id = IDS.linh;
        },
      ],
      [
        'the conversion count',
        'countConversions',
        ([id]) => id === BEN,
        () => undefined,
      ],
      [
        'the friends count',
        'countInvitedFriends',
        ([id]) => id === ALICE,
        () => undefined,
      ],
      [
        'the withdrawal read',
        'withdrawalStatuses',
        ([id]) => id === BEN,
        () => undefined,
      ],
      [
        'the payout-method count',
        'countPayoutMethods',
        ([id]) => id === ALICE,
        () => undefined,
      ],
      [
        'the point read',
        'pointMovements',
        ([id]) => id === BEN,
        () => undefined,
      ],
      [
        'the membership read',
        'memberships',
        ([id]) => id === ALICE,
        () => undefined,
      ],
      ['the tier read', 'membershipTierName', () => true, () => undefined],
      [
        'the read of the admin who froze the wallet',
        'adminUsername',
        () => true,
        () => {
          const ben = userRow(store, IDS.ben);
          ben.wallet_frozen = true;
          ben.wallet_frozen_by = ADMIN_KRIT;
        },
      ],
    ])('%s', async (_label, method, when, arrange) => {
      arrange();
      const boom = failWhen(method, when);
      await expect(preview(ALICE, BEN)).rejects.toBe(boom);
      expect(spy(method)).toHaveBeenCalled();
    });
  });
});
