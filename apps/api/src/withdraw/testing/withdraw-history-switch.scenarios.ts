import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cutMoneyToMicro, cutMoneyToMinor } from '@gogocash/contracts';
import { HttpException, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';

import type { GetWithdrawTransactionsDTO } from '../dto/create-withdraw.dto';
import type { WithdrawHistoryReadContractHarness } from '../withdraw-history-read.port.contract';
import type { WithdrawReadPort } from '../withdraw-read.port';
import { WithdrawService } from '../withdraw.service';

/**
 * #6405 Part 25b: the member's withdrawal history on `WithdrawReadPort`.
 * These scenarios run `WithdrawService.findAll` (`GET /withdraw`) and
 * `detailWithdraw` (`GET /withdraw/detail/:id`) on each leg of the history
 * contract: the MongoDB adapter over in-memory models in CI, and over a real
 * replica set in the `.mongo.spec.ts` leg.
 *
 * The service is built with the User and Withdraw models replaced by ones
 * that throw, naming the model and the method, so a read that still goes to
 * a model fails the scenario and the answers can only come from the port.
 * Every port method is spied, so each scenario also pins which reads the
 * service asks for and with what. Data is synthetic.
 */
type Row = Record<string, unknown>;

type PortCall = {
  method: string;
  args: unknown[];
  /** Set when the port call rejected: the rejection exactly as the service saw it. */
  rejected?: { reason: unknown };
};

const MEMBER = 1;
const ROW = 2;

/** A fixed 24-hex id in lower case: `64052c`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `64052c${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));

const MEMBER_HEX = hexOf(MEMBER, 0xabc1);
const MEMBER_ID = new Types.ObjectId(MEMBER_HEX);
const OTHER_HEX = hexOf(MEMBER, 0xabc2);
const OTHER_ID = new Types.ObjectId(OTHER_HEX);
const UNKNOWN_HEX = hexOf(MEMBER, 0xdead);

const day = (n: number) =>
  new Date(`2026-10-${String(n).padStart(2, '0')}T10:00:00.000Z`);
const rowHex = (n: number) => idOf(ROW, 0x300 + n).toHexString();

const stored = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const member = (id: Types.ObjectId, over: Row = {}): Row =>
  stored({
    _id: id,
    username: `Member ${id.toHexString().slice(-4)}`,
    email: `member-${id.toHexString().slice(-4)}@example.invalid`,
    mobile: `+6600000${id.toHexString().slice(-4)}`,
    market: 'TH',
    ...over,
  });

const withdrawal = (n: number, over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x300 + n),
    user_id: MEMBER_ID,
    mycashback_id: [],
    status: 'pending',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 100,
    amount_net: 85,
    bank_name: 'Synthetic Bank',
    account_name: 'Synthetic Member',
    account_number: '000111222',
    createdAt: day(Math.min(28, Math.max(1, n))),
    ...over,
  });

const params = (over: Row = {}): GetWithdrawTransactionsDTO =>
  over as unknown as GetWithdrawTransactionsDTO;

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
                `the withdrawal history reached the ${name} model (${String(prop)}) itself, not through WithdrawReadPort`,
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
              throw new Error(
                `the withdrawal history used ${name}.${String(prop)}`,
              );
            },
    },
  ) as never;

/**
 * `WithdrawService` by position, over `port`, with the two models the
 * history used to read refusing and every other collaborator unused.
 */
const serviceOver = (port: WithdrawReadPort): WithdrawService =>
  new WithdrawService(
    refusingModel('User'),
    refusingModel('Withdraw'),
    unused('FeeRate model'),
    unused('Offer model'),
    unused('Conversion model'),
    unused('RewardList model'),
    unused('Quest model'),
    unused('WithdrawMethod model'),
    unused('UserMyCashback model'),
    unused('WithdrawFeeCoupon model'),
    unused('WithdrawFeeCouponRedemption model'),
    unused('GoGoPassBenefitRedemption model'),
    unused('Membership model'),
    unused('WalletAdjustment model'),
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
        const call: PortCall = { method: prop, args };
        calls.push(call);
        return Promise.resolve(
          (value as (...a: unknown[]) => unknown).apply(target, args),
        ).catch((reason: unknown) => {
          call.rejected = { reason };
          throw reason;
        });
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
const callsOf = (calls: PortCall[]) =>
  calls.map((call) => [call.method, ...call.args.map(asText)]);
const oid = (id: Types.ObjectId) => `ObjectId(${id.toHexString()})`;

/** The calls of `method` that the port rejected, with the rejection each made. */
const rejectedCalls = (calls: PortCall[], method: string): PortCall[] =>
  calls.filter((call) => call.method === method && call.rejected);

/**
 * The store's own failure reached the caller: the very error the failing port
 * call rejected with (`toBe`, so a service that wraps it, replaces it or
 * answers a refusal for it fails), and not a model the service should no
 * longer call.
 */
const expectStoreFailure = (failure: unknown, failed: PortCall): void => {
  expect(failed.rejected?.reason).toBeInstanceOf(Error);
  expect(failure).toBe(failed.rejected?.reason);
  expect(failure).not.toBeInstanceOf(HttpException);
  expect(String(failure)).not.toMatch(/not through WithdrawReadPort/);
};

const idsOf = (rows: unknown): string[] =>
  (rows as Row[]).map((row) => String(row._id));

export function describeWithdrawHistorySwitch(
  label: string,
  makeHarness: () => WithdrawHistoryReadContractHarness,
): void {
  describe(`WithdrawService history on WithdrawReadPort (${label}, #6405 Part 25b)`, () => {
    const harness = makeHarness();
    let calls: PortCall[];
    let service: WithdrawService;

    const serviceOn = (port: WithdrawReadPort): WithdrawService => {
      const watched = spied(port);
      calls = watched.calls;
      return serviceOver(watched.port);
    };

    /**
     * The working port, with only `method` answering the store failure: every
     * call of it, or only the calls whose arguments `only` accepts.
     */
    const portBrokenAt = (
      method: keyof WithdrawReadPort,
      only: (args: unknown[]) => boolean = () => true,
    ): WithdrawReadPort => {
      const broken = harness.brokenPort();
      const working = harness.port();
      return new Proxy(working, {
        get: (target, prop, receiver) => {
          if (prop !== method) return Reflect.get(target, prop, receiver);
          return (...args: unknown[]) => {
            const source = only(args) ? broken : working;
            return (source[method] as (...a: unknown[]) => unknown).apply(
              source,
              args,
            );
          };
        },
      });
    };

    beforeEach(async () => {
      await harness.reset();
      service = serviceOn(harness.port());
    });

    /** The member's history, with a decoy beside each group. */
    const storeHistory = async () => {
      await harness.store('users', member(OTHER_ID), member(MEMBER_ID));
      await harness.store(
        'withdraws',
        withdrawal(1, { status: 'pending', amount_net: 10.25 }),
        withdrawal(4, { status: 'pending', amount_net: 20.5 }),
        withdrawal(2, { status: 'paid', amount_net: 30 }),
        withdrawal(3, { status: 'approved', amount_net: 40 }),
        withdrawal(5, { status: 'returned', amount_net: 1.75 }),
        withdrawal(6, { status: 'awaiting_payout_details', amount_net: 5 }),
        // Another member's withdrawals, one in each group.
        withdrawal(7, { user_id: OTHER_ID, status: 'pending' }),
        withdrawal(8, { user_id: OTHER_ID, status: 'paid' }),
        withdrawal(9, { user_id: OTHER_ID, status: 'rejected' }),
      );
    };

    describe('findAll', () => {
      it('answers the page, its total and the three counts from the port reads alone, with each decoy left out', async () => {
        await storeHistory();

        const page = await service.findAll(params(), MEMBER_HEX);

        expect(idsOf(page.data)).toEqual([
          rowHex(6),
          rowHex(5),
          rowHex(4),
          rowHex(3),
          rowHex(2),
          rowHex(1),
        ]);
        expect(page.pagination).toEqual({
          total: 6,
          page: 1,
          limit: 10,
          totalPages: 1,
        });
        // 10.25 + 20.5 + 30 + 40 + 1.75 + 5: every row on the page.
        expect(page.totalAmount).toBe(107.5);
        expect({
          pending: page.pending,
          approved: page.approved,
          rejected: page.rejected,
        }).toEqual({ pending: 2, approved: 2, rejected: 1 });
      });

      it('asks the port for the member, then the page and its total together, then the pending, settled and released counts', async () => {
        await storeHistory();

        await service.findAll(
          params({ page: '3', limit: '2', search: 'Synthetic' }),
          MEMBER_HEX,
        );

        expect(callsOf(calls)).toEqual([
          ['findMember', MEMBER_HEX],
          [
            'memberWithdrawals',
            oid(MEMBER_ID),
            { search: 'Synthetic', skip: 4, limit: 2 },
          ],
          ['countMemberWithdrawals', oid(MEMBER_ID), 'Synthetic'],
          ['countMemberWithdrawalsIn', oid(MEMBER_ID), 'pending'],
          ['countMemberWithdrawalsIn', oid(MEMBER_ID), 'settled'],
          ['countMemberWithdrawalsIn', oid(MEMBER_ID), 'released'],
        ]);
      });

      it('bounds the page and the limit before it reads', async () => {
        await storeHistory();
        const cases: Array<[Row, { skip: number; limit: number }]> = [
          [{}, { skip: 0, limit: 10 }],
          [
            { page: '0', limit: '500' },
            { skip: 0, limit: 50 },
          ],
          [
            { page: '-3', limit: '0' },
            { skip: 0, limit: 10 },
          ],
          [
            { page: '2.9', limit: '-4' },
            { skip: 1, limit: 1 },
          ],
          [
            { page: 'x', limit: 'y' },
            { skip: 0, limit: 10 },
          ],
        ];

        for (const [given, expected] of cases) {
          calls.length = 0;
          await service.findAll(params(given), MEMBER_HEX);
          const pageCall = calls.find(
            (call) => call.method === 'memberWithdrawals',
          );
          expect([given, pageCall?.args[1]]).toEqual([
            given,
            { search: undefined, ...expected },
          ]);
        }
      });

      it('pages from the newest, and counts the pages from the total', async () => {
        await storeHistory();

        const page = await service.findAll(
          params({ page: '2', limit: '4' }),
          MEMBER_HEX,
        );

        expect(idsOf(page.data)).toEqual([rowHex(2), rowHex(1)]);
        expect(page.pagination).toEqual({
          total: 6,
          page: 2,
          limit: 4,
          totalPages: 2,
        });
        // Only the rows on this page.
        expect(page.totalAmount).toBe(40.25);
        // The counts are the member's whole history, whatever the page.
        expect([page.pending, page.approved, page.rejected]).toEqual([2, 2, 1]);
      });

      it('passes the search to the port as typed, and the answer matches it literally', async () => {
        await harness.store('users', member(MEMBER_ID));
        await harness.store(
          'withdraws',
          withdrawal(1, { bank_name: 'bank a.c' }),
          withdrawal(2, { bank_name: 'bank abc' }),
          withdrawal(3, { account_number: 'A.C-3' }),
        );

        const page = await service.findAll(
          params({ search: 'a.c' }),
          MEMBER_HEX,
        );

        expect(idsOf(page.data)).toEqual([rowHex(3), rowHex(1)]);
        expect(page.pagination.total).toBe(2);
        // The counts do not look at the search.
        expect(page.pending).toBe(3);
      });

      it('answers an empty history with no pages and every count 0', async () => {
        await harness.store('users', member(MEMBER_ID));
        await harness.store('withdraws', withdrawal(1, { user_id: OTHER_ID }));

        await expect(service.findAll(params(), MEMBER_HEX)).resolves.toEqual({
          data: [],
          pagination: { total: 0, page: 1, limit: 10, totalPages: 0 },
          totalAmount: 0,
          pending: 0,
          approved: 0,
          rejected: 0,
        });
      });

      it('refuses a member the port does not find with 401, and reads nothing else', async () => {
        await storeHistory();

        await expect(
          service.findAll(params(), UNKNOWN_HEX),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(callsOf(calls)).toEqual([['findMember', UNKNOWN_HEX]]);
      });

      it('rejects an id that is not an id with the ObjectId cast failure, never a refusal', async () => {
        await storeHistory();

        const failure = await service
          .findAll(params(), 'not-an-object-id')
          .then(
            () => 'answered',
            (error: unknown) => error,
          );

        // The port call's own rejection, and the cast failure the id makes.
        const [failed] = rejectedCalls(calls, 'findMember');
        expect(failure).toBe(failed?.rejected?.reason);
        expect(failure).toMatchObject({
          name: 'BSONError',
          message: expect.stringMatching(/24 character hex string/),
        });
        expect(failure).not.toBeInstanceOf(HttpException);
        expect(calls.map((call) => call.method)).toEqual(['findMember']);
      });

      it('rejects with the store failure itself when the store is down', async () => {
        const failure = await serviceOn(harness.brokenPort())
          .findAll(params(), MEMBER_HEX)
          .then(
            () => 'answered',
            (error: unknown) => error,
          );

        // The member read is the first, and the one that failed.
        expect(callsOf(calls)).toEqual([['findMember', MEMBER_HEX]]);
        expectStoreFailure(failure, calls[0]);
      });

      it.each(['memberWithdrawals', 'countMemberWithdrawals'] as const)(
        'rejects with the store failure itself when only %s fails, never a page with a gap',
        async (method) => {
          await storeHistory();

          const failure = await serviceOn(portBrokenAt(method))
            .findAll(params(), MEMBER_HEX)
            .then(
              () => 'answered',
              (error: unknown) => error,
            );

          const failed = rejectedCalls(calls, method);
          expect(failed).toHaveLength(1);
          expectStoreFailure(failure, failed[0]);
          // No other read failed, and no count was read after the page failed.
          expect(calls.filter((call) => call.rejected)).toEqual(failed);
          expect(
            calls.filter((call) => call.method === 'countMemberWithdrawalsIn'),
          ).toEqual([]);
        },
      );

      it.each(['pending', 'settled', 'released'] as const)(
        'rejects with the store failure itself when only the %s count fails after the reads before it succeeded, never a count of 0',
        async (bucket) => {
          await storeHistory();
          const buckets = ['pending', 'settled', 'released'];

          const failure = await serviceOn(
            portBrokenAt(
              'countMemberWithdrawalsIn',
              (args) => args[1] === bucket,
            ),
          )
            .findAll(params(), MEMBER_HEX)
            .then(
              () => 'answered',
              (error: unknown) => error,
            );

          // The member, page and total reads, and each count before this
          // bucket's, were asked and answered; this bucket's is the last
          // read, and the only one that failed.
          expect(callsOf(calls)).toEqual([
            ['findMember', MEMBER_HEX],
            ['memberWithdrawals', oid(MEMBER_ID), { skip: 0, limit: 10 }],
            ['countMemberWithdrawals', oid(MEMBER_ID), undefined],
            ...buckets
              .slice(0, buckets.indexOf(bucket) + 1)
              .map((name) => [
                'countMemberWithdrawalsIn',
                oid(MEMBER_ID),
                name,
              ]),
          ]);
          const failed = calls.filter((call) => call.rejected);
          expect(failed).toHaveLength(1);
          expect(failed[0]).toBe(calls[calls.length - 1]);
          expectStoreFailure(failure, failed[0]);
        },
      );
    });

    describe('detailWithdraw', () => {
      it("answers the member's own withdrawal with its owner's id, email and mobile", async () => {
        await storeHistory();

        const row = (await service.detailWithdraw(
          rowHex(2),
          MEMBER_HEX,
        )) as unknown as Row;

        expect(row._id).toEqual(idOf(ROW, 0x302));
        expect(row.status).toBe('paid');
        expect(row.amount_net).toBe(30);
        expect(row.user_id).toEqual({
          _id: MEMBER_ID,
          email: `member-${MEMBER_HEX.slice(-4)}@example.invalid`,
          mobile: `+6600000${MEMBER_HEX.slice(-4)}`,
        });
        expect(callsOf(calls)).toEqual([
          ['findWithdrawalDetail', rowHex(2), MEMBER_HEX],
        ]);
      });

      it("answers null to a member who asks for another member's withdrawal", async () => {
        await storeHistory();

        await expect(
          service.detailWithdraw(rowHex(8), MEMBER_HEX),
        ).resolves.toBeNull();
        await expect(
          service.detailWithdraw(rowHex(2), OTHER_HEX),
        ).resolves.toBeNull();
      });

      it("answers any member's withdrawal when no requester is given, and says so to the port", async () => {
        await storeHistory();

        const row = (await service.detailWithdraw(rowHex(8))) as unknown as Row;

        expect(row._id).toEqual(idOf(ROW, 0x308));
        expect((row.user_id as Row)._id).toEqual(OTHER_ID);
        expect(callsOf(calls)).toEqual([
          ['findWithdrawalDetail', rowHex(8), undefined],
        ]);
      });

      it('answers null for an id no withdrawal has', async () => {
        await storeHistory();

        await expect(
          service.detailWithdraw(rowHex(99), MEMBER_HEX),
        ).resolves.toBeNull();
      });

      it('rejects with the store failure itself when the store is down', async () => {
        const failure = await serviceOn(harness.brokenPort())
          .detailWithdraw(rowHex(2), MEMBER_HEX)
          .then(
            () => 'answered',
            (error: unknown) => error,
          );

        expect(callsOf(calls)).toEqual([
          ['findWithdrawalDetail', rowHex(2), MEMBER_HEX],
        ]);
        expectStoreFailure(failure, calls[0]);
      });
    });

    describe('D11: the history keeps each money vector to its minor unit', () => {
      it.each([2, 6] as const)(
        "one withdrawal's amount_net, read through the port, is the page's total to the minor unit (scale %i)",
        async (scale) => {
          const vectors = moneyVectors(scale);
          expect(vectors.length).toBeGreaterThan(0);
          const members = vectors.map((_, i) => idOf(MEMBER, 0x1000 + i));
          await harness.store('users', ...members.map((id) => member(id)));
          await harness.store(
            'withdraws',
            ...vectors.map(({ amount }, i) =>
              withdrawal(0x100 + i, {
                user_id: members[i],
                amount_total: amount,
                amount_net: amount,
              }),
            ),
          );

          const mismatches: string[] = [];
          for (const [i, { amount, minor }] of vectors.entries()) {
            const page = await service.findAll(
              params(),
              members[i].toHexString(),
            );
            const total = page.totalAmount;
            if (!Object.is(total, amount) || minorOf(total, scale) !== minor) {
              mismatches.push(`${amount}: ${String(total)}`);
            }
          }
          expect(mismatches).toEqual([]);
        },
      );
    });
  });
}
