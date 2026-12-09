import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cutMoneyToMicro, cutMoneyToMinor } from '@gogocash/contracts';
import {
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { resetFxRatesCacheForTests } from 'src/utils/helper';

import type { WithdrawReadPort } from '../withdraw-read.port';
import type { WithdrawReadContractHarness } from '../withdraw-read.port.contract';
import { WithdrawService } from '../withdraw.service';

/**
 * #6405 Part 25a: the balance gate on `WithdrawReadPort`. These scenarios
 * run `WithdrawService.checkWithdraw`, `checkWithdrawMyCashback` and (through
 * it) `findUserByLinkedMyCashbackId` on each leg of the read port's contract:
 * the MongoDB adapter over in-memory models in CI, and over a real replica
 * set in the `.mongo.spec.ts` leg.
 *
 * The service is built with every model these reads used to call replaced
 * by one that throws, naming the model and the method. So a read that still
 * goes to a model fails the scenario, and the figures can only come from the
 * port. Every port method is spied, so each scenario also pins which reads
 * the gate asks for and with what.
 *
 * The figures are worked out by hand from the stored rows below (the fee is
 * 10 %, and every purchase is from before the Max cap cut-over, so no cap
 * applies). The FX site answers a fixed table. Data is synthetic.
 */
type Row = Record<string, unknown>;

type PortCall = { method: string; args: unknown[] };

const MEMBER = 1;
const ROW = 2;
const ACCOUNT = 3;

/** A fixed 24-hex id in lower case: `640525`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640525${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));

const MEMBER_HEX = hexOf(MEMBER, 0xabc1);
const MEMBER_ID = new Types.ObjectId(MEMBER_HEX);
const OTHER_ID = idOf(MEMBER, 0xabc2);
const ACCOUNT_1 = idOf(ACCOUNT, 1);
const ACCOUNT_2 = idOf(ACCOUNT, 2);
const UNKNOWN_HEX = hexOf(MEMBER, 0xdead);

/** Before the Max cap cut-over (26 Jul 2026): the fee applies, no cap. */
const PURCHASED_AT = new Date('2026-07-01T03:00:00.000Z');

/** THB per USD in the FX site's USD table. */
const THB_PER_USD = 32.4817;
const FX_TABLES: Record<string, Record<string, number>> = {
  USD: { USD: 1, THB: THB_PER_USD, VND: 25431.5, CNY: 7.1043, EUR: 0.9213 },
  THB: { THB: 1, USD: 0.030787, VND: 782.95, CNY: 0.218716, EUR: 0.028364 },
};
const FX_URL = /^https:\/\/api\.exchangerate-api\.com\/v4\/latest\/(\w+)$/;

/** The switches these reads look at: unset unless a scenario sets one. */
const PINNED_SWITCHES = [
  'MAX_CAP_ENFORCE_FROM',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
  'PAID_ONLY_WITHDRAW_FROM',
  'HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED',
  'CASHBACK_LOCK_ENABLED',
  'BOT_FX_ENABLED',
  'BOT_FX_API_KEY',
] as const;

const stored = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const member = (id: Types.ObjectId, over: Row = {}): Row =>
  stored({
    _id: id,
    username: `Member ${id.toHexString().slice(-4)}`,
    email: `member-${id.toHexString().slice(-4)}@example.invalid`,
    market: 'TH',
    mycashback_linked_ids: [ACCOUNT_1],
    ...over,
  });

const feeRate = (over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 1),
    system: 10,
    max_cap: 1000,
    fee_withdraw_thb: 15,
    fee_withdraw_usd: 0.5,
    ...over,
  });

const conversion = (n: number, over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x100 + n),
    user_id: MEMBER_ID,
    conversion_status: 'approved',
    conversion_id: `p25a-${n}`,
    offer_id: 'offer-1',
    source: 'involve',
    currency: 'THB',
    payout: 100,
    datetime_conversion: PURCHASED_AT,
    ...over,
  });

const offer = (over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x200),
    offer_id: 'offer-1',
    source: 'involve',
    name: 'Shop 1',
    max_cap: 50,
    ...over,
  });

const withdrawal = (n: number, over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x300 + n),
    user_id: MEMBER_ID,
    mycashback_id: [],
    status: 'pending',
    currency: 'THB',
    amount_total: 20,
    amount_net: 20,
    ...over,
  });

const adjustment = (n: number, over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x400 + n),
    user_id: MEMBER_ID,
    type: 'credit',
    amount: 5,
    currency: 'THB',
    ...over,
  });

const account = (id: Types.ObjectId, over: Row = {}): Row =>
  stored({
    _id: id,
    buyerId: `buyer-${id.toHexString().slice(-4)}`,
    buyerToken: 'synthetic-token',
    balance: [{ amount: 120.5, currency: 'THB' }],
    ...over,
  });

/** An admin who reads only these markets. */
const marketsOnly = (...countries: string[]): AdminGeoAccess =>
  ({
    scope: { kind: 'country', countries },
    countrySet: countries,
  }) as unknown as AdminGeoAccess;

type Vector = { input: string; minor?: number; listed?: unknown };
type VectorGroup = { name: string; scale: number; vectors: Vector[] };

/** The money vectors with a minor unit, at one scale. */
function moneyVectors(scale: 2 | 6): Array<{ amount: number; minor: number }> {
  const file = JSON.parse(
    readFileSync(
      path.join(
        __dirname,
        '../../../../../packages/contracts/src/money-vectors.json',
      ),
      'utf8',
    ),
  ) as { groups: VectorGroup[] };
  return file.groups
    .filter((group) => group.scale === scale)
    .flatMap((group) => group.vectors)
    .filter((vector) => !vector.listed && typeof vector.minor === 'number')
    .map((vector) => ({
      amount: Number(vector.input),
      minor: vector.minor as number,
    }));
}

const minorOf = (amount: number, scale: 2 | 6): number =>
  (scale === 2 ? cutMoneyToMinor(amount) : cutMoneyToMicro(amount)) + 0;

/**
 * A model these reads used to call: any method throws, naming the model and
 * the method, so a read that bypasses the port fails the scenario.
 */
const refusingModel = (name: string): never =>
  new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === 'then'
          ? undefined
          : () => {
              throw new Error(
                `the balance gate reached the ${name} model (${String(prop)}) itself, not through WithdrawReadPort`,
              );
            },
    },
  ) as never;

/** A collaborator none of these reads uses. */
const unused = (name: string): never =>
  new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === 'then'
          ? undefined
          : () => {
              throw new Error(`the balance gate used ${name}.${String(prop)}`);
            },
    },
  ) as never;

/**
 * `WithdrawService` by position, over `port`, with every model the balance
 * gate used to read refusing and every other collaborator unused.
 */
const serviceOver = (port: WithdrawReadPort): WithdrawService =>
  new WithdrawService(
    refusingModel('User'),
    refusingModel('Withdraw'),
    refusingModel('FeeRate'),
    unused('Offer model'),
    refusingModel('Conversion'),
    unused('RewardList model'),
    unused('Quest model'),
    unused('WithdrawMethod model'),
    refusingModel('UserMyCashback'),
    unused('WithdrawFeeCoupon model'),
    unused('WithdrawFeeCouponRedemption model'),
    unused('GoGoPassBenefitRedemption model'),
    unused('Membership model'),
    refusingModel('WalletAdjustment'),
    unused('InvolveService'),
    unused('PointService'),
    unused('connection'),
    unused('AdminActivityService'),
    unused('NotificationService'),
    unused('OpsAlertService'),
    unused('RevenueCat options'),
    unused('GoGoPassIndexReadinessService'),
    unused('MarketAvailabilityService'),
    undefined, // analytics
    undefined, // countries
    undefined, // reauthProofs
    undefined, // rewardKeyRefusalModel
    undefined, // rewardKeyReleaseModel
    undefined, // prizeConfirmation
    port,
  );

/** Every call to `port`, in order, with its arguments. */
function spied(port: WithdrawReadPort): {
  port: WithdrawReadPort;
  calls: PortCall[];
} {
  const calls: PortCall[] = [];
  const proxy = new Proxy(port, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function' || typeof prop !== 'string') {
        return value;
      }
      return (...args: unknown[]) => {
        calls.push({ method: prop, args });
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { port: proxy, calls };
}

/** The ids and values of a call's arguments, as text, for comparison. */
const asText = (value: unknown): unknown => {
  if (value instanceof Types.ObjectId)
    return `ObjectId(${value.toHexString()})`;
  if (Array.isArray(value)) return value.map(asText);
  return value;
};
/**
 * The store's own failure reached the caller: an error, not a refusal the
 * gate answers for a missing row, and not a model the gate should no longer
 * call.
 */
const expectStoreFailure = (failure: unknown): void => {
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(HttpException);
  expect(String(failure)).not.toMatch(/not through WithdrawReadPort/);
};
const callsOf = (calls: PortCall[]) =>
  calls.map((call) => [call.method, ...call.args.map(asText)]);
const oid = (id: Types.ObjectId) => `ObjectId(${id.toHexString()})`;

export function describeWithdrawReadSwitch(
  label: string,
  makeHarness: () => WithdrawReadContractHarness,
): void {
  describe(`WithdrawService on WithdrawReadPort (${label}, #6405 Part 25a)`, () => {
    const harness = makeHarness();
    let calls: PortCall[];
    let service: WithdrawService;
    let fetchSpy: jest.SpyInstance;
    let savedSwitches: Array<readonly [string, string | undefined]> = [];

    const serviceOn = (port: WithdrawReadPort): WithdrawService => {
      const watched = spied(port);
      calls = watched.calls;
      return serviceOver(watched.port);
    };

    /** The working port, with only `method` answering the store failure. */
    const portBrokenAt = (method: keyof WithdrawReadPort): WithdrawReadPort => {
      const broken = harness.brokenPort();
      return new Proxy(harness.port(), {
        get: (target, prop, receiver) =>
          prop === method
            ? (broken[method] as (...args: unknown[]) => unknown).bind(broken)
            : Reflect.get(target, prop, receiver),
      });
    };

    /**
     * Empties the stores and builds the service again over a fresh port: the
     * in-memory leg's port holds the models it was built on.
     */
    const resetStore = async () => {
      await harness.reset();
      service = serviceOn(harness.port());
    };

    beforeEach(async () => {
      savedSwitches = PINNED_SWITCHES.map(
        (name) => [name, process.env[name]] as const,
      );
      for (const name of PINNED_SWITCHES) delete process.env[name];
      resetFxRatesCacheForTests();
      fetchSpy = jest.spyOn(global, 'fetch').mockImplementation((async (
        input: unknown,
      ) => {
        const base = FX_URL.exec(String(input))?.[1];
        const rates = base ? FX_TABLES[base] : undefined;
        if (!rates) return { ok: false, status: 404, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ base, rates }) };
      }) as never);
      await resetStore();
    });

    afterEach(() => {
      fetchSpy.mockRestore();
      resetFxRatesCacheForTests();
      for (const [name, value] of savedSwitches) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    /** The member's whole balance, with a decoy beside each row. */
    const storeBalance = async () => {
      await harness.store('users', member(OTHER_ID), member(MEMBER_ID));
      await harness.store('feeRates', feeRate());
      await harness.store('offers', offer());
      await harness.store(
        'conversions',
        conversion(1),
        conversion(2, { payout: 50.5 }),
        // Another member's purchase.
        conversion(3, { user_id: OTHER_ID, payout: 1000 }),
      );
      await harness.store(
        'withdraws',
        withdrawal(1),
        // Another member's withdrawal, and one that holds no money.
        withdrawal(2, { user_id: OTHER_ID, amount_total: 300 }),
        withdrawal(3, { status: 'rejected', amount_total: 400 }),
        // The MyCashback companion, booked under another member on purpose
        // (#810), and a voided one.
        withdrawal(4, {
          user_id: OTHER_ID,
          mycashback_id: [ACCOUNT_1],
          amount_total: 20.5,
          amount_net: 20.5,
        }),
        withdrawal(5, {
          mycashback_id: [ACCOUNT_1],
          amount_total: 7,
          amount_net: 7,
          mycashback_voided_at: new Date('2026-10-02T00:00:00.000Z'),
        }),
      );
      await harness.store(
        'walletAdjustments',
        adjustment(1),
        adjustment(2, { user_id: OTHER_ID, amount: 900 }),
      );
      await harness.store(
        'myCashbackAccounts',
        account(ACCOUNT_1),
        account(ACCOUNT_2, { balance: [{ amount: 999, currency: 'THB' }] }),
      );
    };

    /** The MyCashback figures of ACCOUNT_1: 120.50 less the 20.50 held. */
    const ACCOUNT_1_FIGURES = {
      totalMyCashbackTHB: 120.5,
      availableTHB: 100,
      withdrawnTHB: 0,
      pendingTHB: 20.5,
    };

    describe('checkWithdraw', () => {
      it('works the balance out from the port reads alone, with each decoy left out', async () => {
        await storeBalance();

        const result = await service.checkWithdraw(MEMBER_HEX);

        // 90 + 45.45 net of the 10 % fee, less the 20 held, plus the 5 credit.
        expect(result.totalPayoutTHB).toBeCloseTo(120.45, 9);
        expect(result.netAmountTHB).toBeCloseTo(120.45, 9);
        expect(result.walletAdjustmentTHB).toBe(5);
        expect(result.MCBCashback).toMatchObject(ACCOUNT_1_FIGURES);
        expect(result.availableWithdrawMCBTHB).toBe(100);
        expect(result.feeAmountTHB).toBe(15);
        expect(result.feeAmount).toBe(0.5);
        expect(result.feePercentage).toBe(10);
        expect(
          result.data.map((row) => String(row.conversion_id)).sort(),
        ).toEqual(['p25a-1', 'p25a-2']);
      });

      it('asks the port for the member once, the fee row, and the three balance reads by the member id and the fee row cap', async () => {
        await storeBalance();

        await service.checkWithdraw(MEMBER_HEX);

        expect(callsOf(calls)).toEqual([
          ['findMember', MEMBER_HEX],
          ['findFeeRate'],
          ['withdrawableConversions', oid(MEMBER_ID), null, 1000],
          ['reservedWithdrawals', oid(MEMBER_ID)],
          ['walletAdjustments', oid(MEMBER_ID)],
          ['myCashbackAccounts', [oid(ACCOUNT_1)]],
          ['myCashbackReservedWithdrawals', [oid(ACCOUNT_1)]],
        ]);
      });

      it('answers the fee row the port read, as a plain row with its schema defaults', async () => {
        await storeBalance();

        const { fee } = await service.checkWithdraw(MEMBER_HEX);

        expect(Object.getPrototypeOf(fee)).toBe(Object.prototype);
        expect(fee).toMatchObject({
          system: 10,
          max_cap: 1000,
          fee_withdraw_thb: 15,
          fee_withdraw_usd: 0.5,
          withdraw_regions: [],
        });
        expect(String(fee._id)).toBe(hexOf(ROW, 1));
      });

      it('passes the Confirmed cut-over to the conversions read when it is set', async () => {
        await storeBalance();
        process.env.PAID_ONLY_WITHDRAW_FROM = '2026-10-15T00:00:00.000Z';

        await service.checkWithdraw(MEMBER_HEX);

        const read = calls.find((c) => c.method === 'withdrawableConversions');
        expect(read?.args[1]).toEqual(new Date('2026-10-15T00:00:00.000Z'));
      });

      it('refuses an id that is not an id with 401, before any read', async () => {
        await expect(service.checkWithdraw('not-an-id')).rejects.toEqual(
          new UnauthorizedException({ message: 'User not found' }),
        );
        expect(calls).toEqual([]);
      });

      it('refuses a member the port does not find with 401', async () => {
        await storeBalance();

        await expect(service.checkWithdraw(UNKNOWN_HEX)).rejects.toEqual(
          new UnauthorizedException({ message: 'User not found' }),
        );
      });

      it('refuses with 400 when the port finds no fee row', async () => {
        await harness.store('users', member(MEMBER_ID));

        const refusal = await service
          .checkWithdraw(MEMBER_HEX)
          .catch((error: unknown) => error);

        expect(refusal).toBeInstanceOf(HttpException);
        expect((refusal as HttpException).getStatus()).toBe(400);
        expect((refusal as HttpException).getResponse()).toEqual({
          message:
            'Withdrawals are temporarily unavailable. Please try again later or contact support.',
        });
        expect(calls.map((c) => c.method)).toEqual([
          'findMember',
          'findFeeRate',
        ]);
      });

      it("reads a member with no stored market as the schema's TH, for a market-scoped admin", async () => {
        await harness.store('users', member(MEMBER_ID, { market: undefined }));
        await harness.store('feeRates', feeRate());

        await expect(
          service.checkWithdraw(MEMBER_HEX, marketsOnly('TH')),
        ).resolves.toMatchObject({ totalPayoutTHB: 0 });
        await expect(
          service.checkWithdraw(MEMBER_HEX, marketsOnly('VN')),
        ).rejects.toBeInstanceOf(ForbiddenException);
      });

      it('rejects with the store failure itself, never a refusal, when the store is down', async () => {
        service = serviceOn(harness.brokenPort());

        const failure = await service
          .checkWithdraw(MEMBER_HEX)
          .catch((error: unknown) => error);

        expectStoreFailure(failure);
      });

      // The fee row read runs beside the member read, so a broken store fails
      // both. Breaking one at a time shows neither failure is turned into a
      // refusal (401 for no member, 400 for no fee row).
      it.each(['findMember', 'findFeeRate'] as const)(
        'rejects with the store failure when only the %s read fails',
        async (method) => {
          await storeBalance();
          service = serviceOn(portBrokenAt(method));

          const failure = await service
            .checkWithdraw(MEMBER_HEX)
            .catch((error: unknown) => error);

          expectStoreFailure(failure);
        },
      );
    });

    describe('checkWithdrawMyCashback', () => {
      it('reads the member, then the linked accounts and what is held against them', async () => {
        await storeBalance();

        const result = await service.checkWithdrawMyCashback(MEMBER_HEX);

        expect(result).toMatchObject(ACCOUNT_1_FIGURES);
        expect(result.conversionIdMyCashback.map(String)).toEqual([
          ACCOUNT_1.toHexString(),
        ]);
        expect(callsOf(calls)).toEqual([
          ['findMember', MEMBER_HEX],
          ['myCashbackAccounts', [oid(ACCOUNT_1)]],
          ['myCashbackReservedWithdrawals', [oid(ACCOUNT_1)]],
        ]);
      });

      it('uses the member it is handed and reads no member', async () => {
        await storeBalance();

        await service.checkWithdrawMyCashback(MEMBER_HEX, {
          _id: MEMBER_ID,
          mycashback_linked_ids: [ACCOUNT_1],
        });

        expect(calls.map((c) => c.method)).toEqual([
          'myCashbackAccounts',
          'myCashbackReservedWithdrawals',
        ]);
      });

      it("resolves a MyCashback account id to the member who holds the link, and settles that member's accounts", async () => {
        await storeBalance();

        const result = await service.checkWithdrawMyCashback(
          ACCOUNT_1.toHexString(),
        );

        expect(result).toMatchObject(ACCOUNT_1_FIGURES);
        expect(result).not.toHaveProperty('myCashbackAccountUnlinked');
        expect(callsOf(calls)).toEqual([
          ['findMember', ACCOUNT_1.toHexString()],
          ['findMyCashbackAccount', ACCOUNT_1.toHexString()],
          ['findMyCashbackOwner', oid(ACCOUNT_1)],
          ['myCashbackAccounts', [oid(ACCOUNT_1)]],
          ['myCashbackReservedWithdrawals', [oid(ACCOUNT_1)]],
        ]);
      });

      it('answers zero and unclaimed for an account nobody holds', async () => {
        await storeBalance();

        const result = await service.checkWithdrawMyCashback(
          ACCOUNT_2.toHexString(),
        );

        expect(result).toMatchObject({
          totalMyCashbackTHB: 0,
          availableTHB: 0,
          myCashbackAccountUnlinked: true,
        });
        expect(calls.map((c) => c.method)).toEqual([
          'findMember',
          'findMyCashbackAccount',
          'findMyCashbackOwner',
        ]);
      });

      it('answers zero and unlinked for a member with no linked account, and reads no account', async () => {
        await harness.store(
          'users',
          member(MEMBER_ID, { mycashback_linked_ids: [] }),
        );
        await harness.store('myCashbackAccounts', account(ACCOUNT_1));

        const result = await service.checkWithdrawMyCashback(MEMBER_HEX);

        expect(result).toMatchObject({
          availableTHB: 0,
          myCashbackUserUnlinked: true,
        });
        expect(calls.map((c) => c.method)).toEqual(['findMember']);
      });

      it('refuses with 404 an id that is neither a member nor an account', async () => {
        await storeBalance();

        await expect(
          service.checkWithdrawMyCashback(UNKNOWN_HEX),
        ).rejects.toEqual(new NotFoundException({ message: 'User not found' }));
      });

      it('keeps the known blank-currency defect: grouped under THB, priced as not THB', async () => {
        await harness.store('users', member(MEMBER_ID));
        await harness.store(
          'myCashbackAccounts',
          account(ACCOUNT_1, { balance: [{ amount: 100, currency: '' }] }),
        );

        const result = await service.checkWithdrawMyCashback(MEMBER_HEX);

        // The blank entry keeps `currency: ''`, so the USD sum divides it
        // as THB and the THB sum multiplies it as USD (#6405 Part 22a note).
        expect(result.totalMyCashbackUSD).toBeCloseTo(100 / THB_PER_USD, 9);
        expect(result.totalMyCashbackTHB).toBeCloseTo(100 * THB_PER_USD, 9);
      });

      it('rejects with the store failure itself when the store is down', async () => {
        service = serviceOn(harness.brokenPort());

        const failure = await service
          .checkWithdrawMyCashback(MEMBER_HEX)
          .catch((error: unknown) => error);

        expectStoreFailure(failure);
      });

      it('rejects with the store failure when only the owner read fails', async () => {
        await storeBalance();
        service = serviceOn(portBrokenAt('findMyCashbackOwner'));

        const failure = await service
          .checkWithdrawMyCashback(ACCOUNT_1.toHexString())
          .catch((error: unknown) => error);

        expectStoreFailure(failure);
        expect(failure).not.toHaveProperty('totalMyCashbackTHB');
      });
    });

    describe('D11: the gate keeps each money vector to its minor unit', () => {
      it('a THB credit, read through the port, is the THB balance to the satang', async () => {
        const vectors = moneyVectors(2).filter(({ amount }) => amount > 0);
        expect(vectors.length).toBeGreaterThanOrEqual(20);
        const seen: Array<[number, number]> = [];
        for (const [i, { amount }] of vectors.entries()) {
          await resetStore();
          await harness.store(
            'users',
            member(MEMBER_ID, { mycashback_linked_ids: [] }),
          );
          await harness.store('feeRates', feeRate());
          await harness.store(
            'walletAdjustments',
            adjustment(i, { amount, currency: 'THB' }),
          );
          const result = await service.checkWithdraw(MEMBER_HEX);
          seen.push([amount, minorOf(result.totalPayoutTHB, 2)]);
        }
        expect(seen).toEqual(
          vectors.map(({ amount, minor }) => [amount, minor]),
        );
      });

      it('a MyCashback balance, read through the port, is what may be drawn, to the satang and the millionth', async () => {
        const cases = [
          ...moneyVectors(2).map((v) => ({ ...v, scale: 2 as const })),
          ...moneyVectors(6).map((v) => ({ ...v, scale: 6 as const })),
        ];
        const seen: Array<[number, number]> = [];
        for (const { amount, scale } of cases) {
          await resetStore();
          await harness.store('users', member(MEMBER_ID));
          await harness.store(
            'myCashbackAccounts',
            account(ACCOUNT_1, {
              balance: [{ amount, currency: scale === 2 ? 'THB' : 'USD' }],
            }),
          );
          const result = await service.checkWithdrawMyCashback(MEMBER_HEX);
          seen.push([
            amount,
            minorOf(
              scale === 2 ? result.availableTHB : result.availableUSD,
              scale,
            ),
          ]);
        }
        expect(seen).toEqual(cases.map(({ amount, minor }) => [amount, minor]));
      });
    });
  });
}
