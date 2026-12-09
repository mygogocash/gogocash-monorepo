import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import * as helper from 'src/utils/helper';
import { WithdrawService } from './withdraw.service';
import { WITHDRAW_RESERVED_STATUSES } from './withdraw-status';
import { withStandInWithdrawReads } from './testing/stand-in-withdraw-reads';

jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  rateCurrencyUSD: jest.fn(),
}));

// Focused unit harness: the default scaffold spec cannot compile the full DI
// graph (pre-existing), so the method under test gets exactly the model seams
// it touches. Reproduces the live staging 500: a fresh phone-OTP user has
// NEITHER mobile NOR email on the user doc, and the MyCashback email lookup
// ran `email: { $regex: undefined }`, which MongoDB rejects.
function buildService({
  user,
  myCashbackFind,
  myCashbackFindById,
  userFindOne,
  withdrawFind,
}: {
  user?: Record<string, unknown>;
  myCashbackFind: jest.Mock;
  myCashbackFindById?: jest.Mock;
  userFindOne?: jest.Mock;
  withdrawFind?: jest.Mock;
}): WithdrawService {
  const service = Object.create(WithdrawService.prototype) as WithdrawService;
  (service as unknown as Record<string, unknown>).userModel = {
    findOne: userFindOne ?? jest.fn().mockResolvedValue(user),
  };
  (service as unknown as Record<string, unknown>).userMyCashbackModel = {
    find: myCashbackFind,
    findById:
      myCashbackFindById ??
      jest.fn(() => ({ lean: jest.fn().mockResolvedValue(null) })),
  };
  (service as unknown as Record<string, unknown>).withdrawModel = {
    find:
      withdrawFind ??
      jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([]),
      })),
  };
  return withStandInWithdrawReads(service);
}

describe('WithdrawService.checkWithdrawMyCashback', () => {
  const userId = new Types.ObjectId().toString();

  /*
   * #1468 — "0.00 THB" on the USER route is ambiguous.
   *
   * The unclaimed signal exists (myCashbackAccountUnlinked) but is computed
   * ONLY when the route id is a UserMyCashback _id. On the user route — the one
   * the reporter was on — a member with no MyCashback link renders a plain 0.00,
   * which reads as "already withdrawn" rather than "no MyCashback account is
   * linked to this member".
   *
   * The distinction is a fact about the USER (are there any linked ids?) and
   * needs no matching, so it does not go near the phone/email heuristic #810
   * deleted. It deliberately does NOT claim money exists anywhere.
   */
  describe('user route > link state is legible', () => {
    it('given a user with NO linked MyCashback account > then says so rather than reporting a bare zero', async () => {
      const myCashbackFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([]),
      }));
      const service = buildService({
        user: { _id: new Types.ObjectId(userId), mycashback_linked_ids: [] },
        myCashbackFind,
      });

      const result = await service.checkWithdrawMyCashback(userId);

      expect(result.myCashbackUserUnlinked).toBe(true);
      // Never confused with the account-route signal: this subject IS a user.
      expect(result.myCashbackAccountUnlinked).toBeUndefined();
      expect(result.totalMyCashbackTHB).toBe(0);
    });

    it('given a LINKED user whose balance is genuinely zero > then stays silent, so zero means nothing left', async () => {
      // The over-correction guard. A flag set for every zero would destroy the
      // very distinction this adds.
      const linkedId = new Types.ObjectId();
      const myCashbackFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([]),
      }));
      const service = buildService({
        user: {
          _id: new Types.ObjectId(userId),
          mycashback_linked_ids: [linkedId],
        },
        myCashbackFind,
      });

      const result = await service.checkWithdrawMyCashback(userId);

      expect(result.myCashbackUserUnlinked).toBeUndefined();
      expect(result.totalMyCashbackTHB).toBe(0);
    });
  });

  it('given a fresh phone-OTP user with neither mobile nor email > then returns zeroed totals without an undefined-email query', async () => {
    const myCashbackFind = jest.fn(() => ({
      lean: jest.fn().mockResolvedValue([]),
    }));
    const service = buildService({
      user: { _id: new Types.ObjectId(userId), provider: 'phone' },
      myCashbackFind,
    });

    const result = await service.checkWithdrawMyCashback(userId);

    expect(result).toEqual({
      totalMyCashbackTHB: 0,
      totalMyCashbackUSD: 0,
      availableUSD: 0,
      availableTHB: 0,
      withdrawnTHB: 0,
      withdrawnUSD: 0,
      pendingTHB: 0,
      pendingUSD: 0,
      conversionIdMyCashback: [],
      // #1468 — this member holds no MyCashback link, so the zero above means
      // "nothing is linked", not "nothing is left". A fresh phone-OTP user is
      // the canonical case, which is why the flag surfaces in this fixture.
      myCashbackUserUnlinked: true,
    });
    // The defect: this was called with { email: { $regex: undefined } }.
    expect(myCashbackFind).not.toHaveBeenCalled();
  });

  // #810 — money may only settle against an explicitly linked MyCashback
  // account. These two replace the old "the email lookup still runs" and
  // "escapes and anchors the email regex" tests: there is no phone or email
  // lookup on this path any more, because matching on a recycled Thai mobile
  // (or an email) is exactly what let one customer inherit another's balance.
  it('given a user with an email and phone but NO link > then nothing is looked up and totals are zero', async () => {
    const myCashbackFind = jest.fn(() => ({
      lean: jest.fn().mockResolvedValue([]),
    }));
    const service = buildService({
      user: {
        _id: new Types.ObjectId(userId),
        email: 'user@example.com',
        mobile: '+66812345678',
        provider: 'google.com',
      },
      myCashbackFind,
    });

    const result = await service.checkWithdrawMyCashback(userId);

    // Fails closed: no query at all, so no balance can be inherited.
    expect(myCashbackFind).not.toHaveBeenCalled();
    expect(result.totalMyCashbackTHB).toBe(0);
    expect(result.totalMyCashbackUSD).toBe(0);
    expect(result.availableTHB).toBe(0);
    expect(result.availableUSD).toBe(0);
    expect(result.conversionIdMyCashback).toEqual([]);
  });

  it('given a linked user > then it resolves by linked _id only', async () => {
    const linkedId = new Types.ObjectId();
    const myCashbackFind = jest.fn(() => ({
      lean: jest.fn().mockResolvedValue([]),
    }));
    const service = buildService({
      user: {
        _id: new Types.ObjectId(userId),
        email: 'user@example.com',
        mobile: '+66812345678',
        mycashback_linked_ids: [linkedId],
        provider: 'google.com',
      },
      myCashbackFind,
    });

    await service.checkWithdrawMyCashback(userId);

    const [[query]] = myCashbackFind.mock.calls as unknown as [
      [Record<string, unknown>],
    ];
    expect(query).toEqual({ _id: { $in: [linkedId] } });
    // No phone/email predicate may survive anywhere in the query.
    expect(JSON.stringify(query)).not.toContain('phoneNumber');
    expect(JSON.stringify(query)).not.toContain('email');
  });

  it('given an already-loaded user doc > then skips userModel.findOne', async () => {
    const userFindOne = jest.fn();
    const myCashbackFind = jest.fn(() => ({
      lean: jest.fn().mockResolvedValue([]),
    }));
    const loadedUser = {
      _id: new Types.ObjectId(userId),
      email: 'user@example.com',
      provider: 'google.com',
    };
    const service = buildService({
      user: loadedUser,
      myCashbackFind,
      userFindOne,
    });

    await service.checkWithdrawMyCashback(userId, loadedUser as never);

    expect(userFindOne).not.toHaveBeenCalled();
  });

  it('given mixed USD and THB balances > then totalMyCashbackUSD sums per-currency conversions', async () => {
    const rateCurrencyUSD = helper.rateCurrencyUSD as jest.Mock;
    rateCurrencyUSD.mockResolvedValue({ THB: 35 });

    const cashbackId = new Types.ObjectId();
    const secondCashbackId = new Types.ObjectId();
    const myCashbackFind = jest.fn(() => ({
      lean: jest.fn().mockResolvedValue([
        {
          _id: cashbackId,
          balance: [{ amount: 10, currency: 'USD' }],
        },
        {
          _id: secondCashbackId,
          balance: [{ amount: 700, currency: 'THB' }],
        },
      ]),
    }));
    const service = buildService({
      user: {
        _id: new Types.ObjectId(userId),
        email: 'user@example.com',
        // Both accounts must be EXPLICITLY linked for their balances to count
        // (#810) — one person legitimately holding two MyCashback accounts is
        // the real case the production data showed, but it now requires a
        // recorded link per account rather than a shared phone number.
        mycashback_linked_ids: [cashbackId, secondCashbackId],
        provider: 'google.com',
      },
      myCashbackFind,
    });

    const result = await service.checkWithdrawMyCashback(userId);

    expect(result.totalMyCashbackUSD).toBeCloseTo(30, 5);
    expect(result.totalMyCashbackTHB).toBeCloseTo(1050, 5);
    expect(result.availableUSD).toBeCloseTo(30, 5);
    expect(result.availableTHB).toBeCloseTo(1050, 5);
  });

  // #5862 (security hunt 8 Nov 2026): a rate table with no THB rate used to
  // divide every THB balance by `undefined` and answer NaN for both totals.
  // It now fails closed with the same 503 the other FX reads send.
  it.each([
    ['no THB rate', {}],
    ['a zero THB rate', { THB: 0 }],
    ['a non-numeric THB rate', { THB: '35' }],
  ])(
    'given a linked balance and %s > then the read is refused with 503 and no withdrawal is read',
    async (_label, table) => {
      (helper.rateCurrencyUSD as jest.Mock).mockResolvedValue(table);
      const cashbackId = new Types.ObjectId();
      const myCashbackFind = jest.fn(() => ({
        lean: jest
          .fn()
          .mockResolvedValue([
            { _id: cashbackId, balance: [{ amount: 700, currency: 'THB' }] },
          ]),
      }));
      const withdrawFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([]),
      }));
      const service = buildService({
        user: {
          _id: new Types.ObjectId(userId),
          mycashback_linked_ids: [cashbackId],
          provider: 'google.com',
        },
        myCashbackFind,
        withdrawFind,
      });

      await expect(
        service.checkWithdrawMyCashback(userId),
      ).rejects.toMatchObject({
        status: 503,
        response: {
          message: 'Currency conversion temporarily unavailable (USD)',
        },
      });
      expect(withdrawFind).not.toHaveBeenCalled();
    },
  );

  // ── Both sides of the ledger must be scoped THE SAME WAY ──────────────────
  // The balance above is scoped by account (`_id: { $in: linkedIds }`). The
  // already-withdrawn deduction must be scoped by account too, and by nothing
  // else. A `user_id` clause on the deduction alone hides a withdrawal that
  // settled against the same account under a different user while still
  // crediting that account's full balance, which pays the same money out twice.
  // Nothing pinned this before, so the clause could be reintroduced silently.
  describe('already-withdrawn deduction scope', () => {
    it('given a linked user > then the deduction query filters by account and status only, never by user_id', async () => {
      (helper.rateCurrencyUSD as jest.Mock).mockResolvedValue({ THB: 35 });

      const cashbackId = new Types.ObjectId();
      const myCashbackFind = jest.fn(() => ({
        lean: jest
          .fn()
          .mockResolvedValue([
            { _id: cashbackId, balance: [{ amount: 1000, currency: 'THB' }] },
          ]),
      }));
      const withdrawFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([]),
      }));
      const service = buildService({
        user: {
          _id: new Types.ObjectId(userId),
          mycashback_linked_ids: [cashbackId],
          provider: 'google.com',
        },
        myCashbackFind,
        withdrawFind,
      });

      await service.checkWithdrawMyCashback(userId);

      const [[query]] = withdrawFind.mock.calls as unknown as [
        [Record<string, unknown>],
      ];
      expect(query).toEqual({
        mycashback_id: { $in: [cashbackId] },
        // #1351 — sourced from `withdraw-status.ts` rather than spelled out, so
        // this predicate cannot drift from the other deduction filters. The set
        // gained `completed`: a legacy row carrying that spelling matched none
        // of them, so its already-paid amount was offered back as withdrawable.
        status: { $in: [...WITHDRAW_RESERVED_STATUSES] },
        // #810 — voided companions stop settling. `null` matches null AND a
        // missing field, so rows written before the field existed are unaffected.
        mycashback_voided_at: null,
      });
      // Spelled out separately: `toEqual` above already rejects an extra key,
      // but this is the assertion whose failure names the actual defect.
      expect(Object.keys(query)).not.toContain('user_id');
      expect(JSON.stringify(query)).not.toContain('user_id');
      // #3113: a returned MyCashback half is back in Available, like a reject.
      expect((query.status as { $in: string[] }).$in).not.toContain('returned');
    });

    it('given a settled withdrawal on the linked account recorded under ANOTHER user_id > then it is deducted, so the balance cannot be paid out twice', async () => {
      (helper.rateCurrencyUSD as jest.Mock).mockResolvedValue({ THB: 35 });

      const cashbackId = new Types.ObjectId();
      const previousOwnerId = new Types.ObjectId();
      const myCashbackFind = jest.fn(() => ({
        lean: jest
          .fn()
          .mockResolvedValue([
            { _id: cashbackId, balance: [{ amount: 8000, currency: 'THB' }] },
          ]),
      }));

      // Stands in for MongoDB: the row was booked by the user the old
      // phone/email heuristic picked, before an operator resolved this contested
      // account to the current user. An account-scoped query returns it; a query
      // that also pinned `user_id` would not, which is what the empty branch
      // reproduces — so reintroducing the clause fails this test.
      const settledUnderPreviousOwner = {
        user_id: previousOwnerId,
        mycashback_id: [cashbackId],
        amount_net: 5000,
        currency: 'THB',
        status: 'paid',
      };
      const withdrawFind = jest.fn((query: Record<string, unknown>) => ({
        lean: jest
          .fn()
          .mockResolvedValue(
            'user_id' in query ? [] : [settledUnderPreviousOwner],
          ),
      }));

      const service = buildService({
        user: {
          _id: new Types.ObjectId(userId),
          mycashback_linked_ids: [cashbackId],
          provider: 'google.com',
        },
        myCashbackFind,
        withdrawFind,
      });

      const result = await service.checkWithdrawMyCashback(userId);

      expect(result.totalMyCashbackTHB).toBeCloseTo(8000, 5);
      // 8000 credited − 5000 already drawn against the same account.
      expect(result.availableTHB).toBeCloseTo(3000, 5);
      expect(result.availableUSD).toBeCloseTo(3000 / 35, 5);
      // The double-payout number: the full balance must NOT be withdrawable.
      expect(result.availableTHB).not.toBeCloseTo(8000, 5);
    });
  });

  // ── Admin subject = a UserMyCashback `_id` ─────────────────────────────────
  // `/withdraw/<mycashbackId>?from=mycashback` asks this method about an ACCOUNT
  // rather than a user. That path used to (a) load the requested document's
  // balance unconditionally — the only balance in the system no link authorised —
  // and (b) resolve "whose account is this" with the deleted phone/email matcher.
  // Both are money-bearing for the operator who adjudicates contested ownership
  // (scripts/backfill-mycashback-links.ts) and then releases the payout.
  describe('admin subject resolved from a MyCashback account id (#810)', () => {
    const requestedAccountId = new Types.ObjectId();
    const ownerId = new Types.ObjectId();
    const strangerId = new Types.ObjectId();
    const strangerAccountId = new Types.ObjectId();

    /** The recycled Thai mobile: the account carries it, a DIFFERENT user has it. */
    const RECYCLED_PHONE = '0812345678';
    const SHARED_EMAIL = 'recycled@example.com';

    /** The requested account, as `usermycashbacks` holds it. */
    const requestedAccount = {
      _id: requestedAccountId,
      email: SHARED_EMAIL,
      phoneNumber: RECYCLED_PHONE,
      balance: [{ amount: 8000, currency: 'THB' }],
    };

    /** Linked to the requested account, and has already drawn 5,000 of it. */
    const owner = {
      _id: ownerId,
      mycashback_linked_ids: [requestedAccountId],
      provider: 'google.com',
    };

    /**
     * Whoever now holds the recycled number. Deliberately RICHER and undrawn, so
     * resolving them produces a visibly different figure: a test that only
     * checked the query shape would still pass if the numbers came from here.
     */
    const stranger = {
      _id: strangerId,
      email: SHARED_EMAIL,
      mobile: `+66${RECYCLED_PHONE.slice(1)}`,
      mycashback_linked_ids: [strangerAccountId],
      provider: 'google.com',
    };

    /**
     * Stands in for `users`. The link query answers with `byLink`; ANY other
     * predicate is a contact-detail match — the heuristic — and answers with the
     * stranger, so reinstating it resolves the wrong person and fails the
     * assertions below rather than silently passing on a null.
     */
    function buildUserFindOne(byLink: Record<string, unknown> | null) {
      return jest.fn((query: Record<string, unknown>) => {
        if ('mycashback_linked_ids' in query) {
          return { exec: () => Promise.resolve(byLink) };
        }
        if ('_id' in query) {
          // No app User carries a UserMyCashback `_id`.
          return Promise.resolve(null);
        }
        return { exec: () => Promise.resolve(stranger) };
      });
    }

    function contactPredicateQueries(userFindOne: jest.Mock) {
      return userFindOne.mock.calls
        .map(([query]) => JSON.stringify(query))
        .filter(
          (query) =>
            query.includes('mobile') ||
            query.includes('email') ||
            query.includes('$or'),
        );
    }

    beforeEach(() => {
      (helper.rateCurrencyUSD as jest.Mock).mockResolvedValue({ THB: 35 });
    });

    it('given a linked account id > then the owner comes from the link and the deduction reflects THAT user’s withdrawals', async () => {
      const userFindOne = buildUserFindOne(owner);
      const myCashbackFindById = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue(requestedAccount),
      }));
      const myCashbackFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([requestedAccount]),
      }));
      const withdrawFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([
          {
            user_id: ownerId,
            mycashback_id: [requestedAccountId],
            amount_net: 5000,
            currency: 'THB',
            status: 'paid',
          },
        ]),
      }));
      const service = buildService({
        myCashbackFind,
        myCashbackFindById,
        userFindOne,
        withdrawFind,
      });

      const result = await service.checkWithdrawMyCashback(
        requestedAccountId.toString(),
      );

      // Ownership was asked of the link, exactly and single-valued.
      expect(userFindOne).toHaveBeenCalledWith({
        mycashback_linked_ids: requestedAccountId,
      });
      expect(contactPredicateQueries(userFindOne)).toEqual([]);
      // The balance is link-derived, not "the document we were handed".
      const [[balanceQuery]] = myCashbackFind.mock.calls as unknown as [
        [Record<string, unknown>],
      ];
      expect(balanceQuery).toEqual({ _id: { $in: [requestedAccountId] } });
      // 8,000 credited − 5,000 the owner has already drawn.
      expect(result.totalMyCashbackTHB).toBeCloseTo(8000, 5);
      expect(result.availableTHB).toBeCloseTo(3000, 5);
      expect(result.myCashbackAccountUnlinked).toBeUndefined();
    });

    it('given the account’s phoneNumber now belongs to a DIFFERENT user > then that user is not resolved and their balance is not shown', async () => {
      const userFindOne = buildUserFindOne(owner);
      const myCashbackFindById = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue(requestedAccount),
      }));
      // Answers per queried id, so a wrong resolution yields a wrong number:
      // the stranger's account is richer and has never been drawn against.
      const myCashbackFind = jest.fn((query: { _id: { $in: unknown[] } }) => ({
        lean: jest.fn().mockResolvedValue(
          query._id.$in.map((id) =>
            String(id) === String(strangerAccountId)
              ? {
                  _id: strangerAccountId,
                  balance: [{ amount: 20000, currency: 'THB' }],
                }
              : requestedAccount,
          ),
        ),
      }));
      const withdrawFind = jest.fn(
        (query: { mycashback_id: { $in: unknown[] } }) => ({
          lean: jest.fn().mockResolvedValue(
            query.mycashback_id.$in.some(
              (id) => String(id) === String(requestedAccountId),
            )
              ? [
                  {
                    user_id: ownerId,
                    mycashback_id: [requestedAccountId],
                    amount_net: 5000,
                    currency: 'THB',
                    status: 'paid',
                  },
                ]
              : [],
          ),
        }),
      );
      const service = buildService({
        myCashbackFind,
        myCashbackFindById,
        userFindOne,
        withdrawFind,
      });

      const result = await service.checkWithdrawMyCashback(
        requestedAccountId.toString(),
      );

      // Nothing may ever be matched on a recycled mobile or a shared email.
      expect(contactPredicateQueries(userFindOne)).toEqual([]);
      const [[balanceQuery]] = myCashbackFind.mock.calls as unknown as [
        [{ _id: { $in: unknown[] } }],
      ];
      expect(balanceQuery._id.$in.map(String)).toEqual([
        String(requestedAccountId),
      ]);
      expect(balanceQuery._id.$in.map(String)).not.toContain(
        String(strangerAccountId),
      );
      // The owner's already-drawn 5,000 is still deducted...
      expect(result.availableTHB).toBeCloseTo(3000, 5);
      // ...so neither the undrawn full balance nor the stranger's is offered.
      expect(result.availableTHB).not.toBeCloseTo(8000, 5);
      expect(result.availableTHB).not.toBeCloseTo(20000, 5);
    });

    it('given an account no user is linked to > then it reports unclaimed, never that account’s balance as available', async () => {
      const userFindOne = buildUserFindOne(null);
      const myCashbackFindById = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue(requestedAccount),
      }));
      const myCashbackFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([requestedAccount]),
      }));
      const service = buildService({
        myCashbackFind,
        myCashbackFindById,
        userFindOne,
      });

      const result = await service.checkWithdrawMyCashback(
        requestedAccountId.toString(),
      );

      // Fails CLOSED and says why: no link, therefore nobody authorised to
      // withdraw it, therefore no available figure — not "0 because it is spent".
      expect(result).toEqual({
        totalMyCashbackTHB: 0,
        totalMyCashbackUSD: 0,
        availableUSD: 0,
        availableTHB: 0,
        withdrawnTHB: 0,
        withdrawnUSD: 0,
        pendingTHB: 0,
        pendingUSD: 0,
        conversionIdMyCashback: [],
        myCashbackAccountUnlinked: true,
      });
      // The pre-fix defect: the requested document's balance was loaded straight
      // into the total, so this account read as 8,000 THB available to whoever
      // the phone match happened to name.
      expect(result.availableTHB).not.toBeCloseTo(8000, 5);
      expect(myCashbackFind).not.toHaveBeenCalled();
      expect(contactPredicateQueries(userFindOne)).toEqual([]);
    });

    it('given an id that is neither a user nor a MyCashback account > then it still 404s', async () => {
      const userFindOne = buildUserFindOne(null);
      const myCashbackFind = jest.fn();
      const service = buildService({
        myCashbackFind,
        myCashbackFindById: jest.fn(() => ({
          lean: jest.fn().mockResolvedValue(null),
        })),
        userFindOne,
      });

      await expect(
        service.checkWithdrawMyCashback(new Types.ObjectId().toString()),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
