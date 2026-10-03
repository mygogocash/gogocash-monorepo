import { Types } from 'mongoose';

import { SolanaSendMemberChecksService } from './solana-send-member-checks';

const W1 = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const W2 = 'AK6h7Yc3BxRKzWRz1gMoBs8XWjjceUgon2eY1CRn3grf';

const lean = (value: unknown) => ({
  lean: () => ({ exec: async () => value }),
});

interface Setup {
  user?: Record<string, unknown> | null;
  entry?: Record<string, unknown> | null;
  bindingWallet?: string | null;
  launched?: boolean;
  withdrawalsEnabled?: boolean;
  cryptoRail?: boolean;
}

function build(setup: Setup = {}) {
  const userId = new Types.ObjectId();
  const binding =
    setup.bindingWallet === null
      ? null
      : { user_id: userId, recipient: setup.bindingWallet ?? W1 };
  const users = {
    findOne: jest.fn(() =>
      lean(setup.user === undefined ? { market: 'TH' } : setup.user),
    ),
  };
  const entries = {
    findOne: jest.fn(() => lean(setup.entry === undefined ? {} : setup.entry)),
  };
  const bindings = {
    findOne: jest.fn((filter: Record<string, unknown>) =>
      lean(
        'user_id' in filter
          ? binding
          : binding && binding.recipient === filter.recipient
            ? binding
            : null,
      ),
    ),
  };
  const marketAvailability = {
    getAvailability: jest.fn(async () => ({
      TH: {
        launched: setup.launched ?? true,
        withdrawalsEnabled: setup.withdrawalsEnabled ?? true,
      },
    })),
  };
  const countries = {
    list: jest.fn(async () => ({
      countries: [
        {
          iso2: 'TH',
          name: 'Thailand',
          timezone: 'Asia/Bangkok',
          locale_ids: [],
          payout_rails:
            setup.cryptoRail === false ? ['bank'] : ['bank', 'crypto'],
          fee_lane: 'THB',
        },
      ],
    })),
  };
  const service = new SolanaSendMemberChecksService(
    users as never,
    entries as never,
    bindings as never,
    marketAvailability as never,
    countries as never,
  );
  return {
    check: () => service.check({ userId, cluster: 'devnet', recipient: W1 }),
  };
}

/** #2989 — the member half of the §9.1 step 2 send-time re-checks. */
describe('SolanaSendMemberChecksService', () => {
  it('given a member still allowed > then ok', async () => {
    await expect(build().check()).resolves.toEqual({ ok: true });
  });

  it.each<[string, Setup]>([
    ['a frozen wallet', { user: { wallet_frozen: true, market: 'TH' } }],
    ['a disabled account', { user: { disabled: true, market: 'TH' } }],
    ['no account', { user: null }],
  ])('given %s > then review account_blocked', async (_label, setup) => {
    await expect(build(setup).check()).resolves.toEqual({
      ok: false,
      kind: 'review',
      reviewReason: 'account_blocked',
    });
  });

  it.each<[string, Setup]>([
    ['no allowlist entry', { entry: null }],
    ['a binding to another wallet', { bindingWallet: W2 }],
    ['no binding at all', { bindingWallet: null }],
  ])('given %s > then review allowlist_removed', async (_label, setup) => {
    await expect(build(setup).check()).resolves.toEqual({
      ok: false,
      kind: 'review',
      reviewReason: 'allowlist_removed',
    });
  });

  it.each<[string, Setup]>([
    ['a market whose withdrawals are braked', { withdrawalsEnabled: false }],
    ['an unlaunched market', { launched: false }],
    ['a market with no crypto rail', { cryptoRail: false }],
  ])('given %s > then hold settlements_paused', async (_label, setup) => {
    await expect(build(setup).check()).resolves.toEqual({
      ok: false,
      kind: 'hold',
      holdReason: 'settlements_paused',
    });
  });
});
