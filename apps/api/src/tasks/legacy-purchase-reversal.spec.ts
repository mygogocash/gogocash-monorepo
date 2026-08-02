import {
  legacyPurchaseReversalKey,
  reverseCompletedPurchaseConversion,
} from './legacy-purchase-reversal';
import { matchesMongoFilter } from 'src/test-support/matches-mongo-filter';

function completedConversion(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'c1',
    conversion_id: 999,
    source: 'involve',
    provider_account: 'default',
    user_id: '68bf99fed9667685c1637607',
    conversion_status: 'rejected',
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    legacy_point_payout_key: 'legacy:purchase:conversion:involve:default:999',
    legacy_point_amount: 250,
    ...overrides,
  };
}

/**
 * `liveDoc` is the actual current database row — defaults to the same
 * snapshot passed to `reverseCompletedPurchaseConversion` when not
 * overridden. The claim's `matchedCount` is DERIVED by evaluating the real
 * filter object against `liveDoc` (via `matchesMongoFilter`), not hardcoded,
 * so every pin in the filter is a behavioural assertion: dropping any pin
 * from production code changes what matches and is caught by a test here,
 * not just by the structural `toEqual` filter-shape test below.
 *
 * `winner` is what the fence-lost `findOne` re-check observes — defaults to
 * `liveDoc` (the realistic case: after a lost claim, a re-read sees the
 * current row), but can be overridden (including to `null`, modeling a row
 * deleted between the claim and the re-check).
 *
 * `callOrder` records 'claim'/'remove' pushes so tests can assert the debit
 * never runs before the claim.
 */
function deps(
  conversionDoc: Record<string, unknown>,
  options: {
    liveDoc?: Record<string, unknown> | null;
    winner?: Record<string, unknown> | null;
  } = {},
) {
  const removed: unknown[][] = [];
  const updates: Array<{
    filter: Record<string, unknown>;
    update: Record<string, unknown>;
  }> = [];
  const callOrder: string[] = [];
  const liveDoc =
    options.liveDoc === undefined ? conversionDoc : options.liveDoc;
  const winner = options.winner === undefined ? liveDoc : options.winner;
  return {
    removed,
    updates,
    callOrder,
    conversionModel: {
      updateOne: jest.fn(function (
        this: void,
        filter: Record<string, unknown>,
        update: Record<string, unknown>,
      ) {
        updates.push({ filter, update });
        callOrder.push('claim');
        const matchedCount = matchesMongoFilter(filter, liveDoc) ? 1 : 0;
        return Promise.resolve({ modifiedCount: matchedCount, matchedCount });
      }),
      findOne: () => ({ lean: () => Promise.resolve(winner) }),
    },
    pointService: {
      removePointsFromUser: (...args: unknown[]) => {
        callOrder.push('remove');
        removed.push(args);
        return Promise.resolve({});
      },
    },
  };
}

describe('reverseCompletedPurchaseConversion', () => {
  it('given a rejected but completed conversion > removes the frozen amount', async () => {
    const conversion = completedConversion();
    const d = deps(conversion);
    const result = await reverseCompletedPurchaseConversion(
      conversion,
      d as never,
    );
    expect(d.removed).toHaveLength(1);
    expect(d.removed[0][1]).toBe(250);
    expect(result.amount).toBe(250);
  });

  it('given a reversal > uses a key distinct from the payout key', async () => {
    const conversion = completedConversion();
    const d = deps(conversion);
    await reverseCompletedPurchaseConversion(conversion, d as never);
    const usedKey = d.removed[0][4];
    expect(usedKey).toBe(legacyPurchaseReversalKey(conversion));
    expect(usedKey).not.toBe(conversion.legacy_point_payout_key);
  });

  it('given a still-approved conversion > refuses to reverse', async () => {
    const conversion = completedConversion({ conversion_status: 'approved' });
    const d = deps(conversion);
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/not reversible/i);
    expect(d.removed).toHaveLength(0);
  });

  // Split from a single combined-variable test: mutating away the add_point
  // guard alone must still fail this one (status is otherwise a valid
  // 'completed' payout), and mutating away the status guard alone must still
  // fail the next one (add_point is otherwise true). A combined test cannot
  // distinguish which guard clause actually fired.
  it('given add_point is not true but the reconciliation status is completed > refuses to reverse', async () => {
    const conversion = completedConversion({ add_point: false });
    const d = deps(conversion);
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/not reversible/i);
    expect(d.removed).toHaveLength(0);
  });

  it('given the reconciliation status is not completed but add_point is true > refuses to reverse', async () => {
    const conversion = completedConversion({
      legacy_point_reconciliation_status: 'ready',
    });
    const d = deps(conversion);
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/not reversible/i);
    expect(d.removed).toHaveLength(0);
  });

  it('given no frozen amount > refuses to reverse rather than guessing', async () => {
    const conversion = completedConversion({ legacy_point_amount: undefined });
    const d = deps(conversion);
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/amount/i);
    expect(d.removed).toHaveLength(0);
  });

  // Every other claim pin fails closed (an absent value can never equal a
  // required literal in the filter). `legacy_point_payout_key` was the one
  // exception: BSON's default `ignoreUndefined` strips an `undefined` filter
  // value before the wire, so an unguarded missing key would silently vanish
  // from the CAS filter instead of blocking the claim — the wrong direction
  // on a debit. Guard it explicitly, before the claim is ever attempted.
  it('given no payout key > refuses to reverse rather than risking an unpinned claim', async () => {
    const conversion = completedConversion({
      legacy_point_payout_key: undefined,
    });
    const d = deps(conversion);
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/payout key/i);
    expect(d.updates).toHaveLength(0);
    expect(d.removed).toHaveLength(0);
  });

  // Mirrors the payout writer's CAS discipline (awardReconciledPurchaseConversion,
  // legacy-purchase-writer.ts:146-172): every precondition read from the
  // caller-supplied snapshot must be re-asserted atomically in the claim
  // filter, or a stale snapshot (an amount the reconciliation planner has
  // since corrected, a payout key it rewrote, or a status Involve's
  // authoritative re-ingest flipped) can win a claim it should have lost.
  it('given a claim attempt > pins every money-relevant precondition into the CAS filter', async () => {
    const conversion = completedConversion();
    const d = deps(conversion);
    await reverseCompletedPurchaseConversion(conversion, d as never);
    expect(d.updates).toHaveLength(1);
    expect(d.updates[0].filter).toEqual({
      _id: conversion._id,
      legacy_point_reconciliation_status: 'completed',
      add_point: true,
      conversion_status: conversion.conversion_status,
      legacy_point_amount: conversion.legacy_point_amount,
      legacy_point_payout_key: conversion.legacy_point_payout_key,
    });
  });

  it('given a successful claim > calls the CAS claim before the point debit', async () => {
    const conversion = completedConversion();
    const d = deps(conversion);
    await reverseCompletedPurchaseConversion(conversion, d as never);
    expect(d.callOrder).toEqual(['claim', 'remove']);
  });

  // Involve stores the provider's status string verbatim (see
  // conversion-ingest.service.ts:173) — it is not guaranteed lowercase. The
  // claim filter must pin the RAW `conversion.conversion_status` (matching
  // whatever case the live row actually has), never the lowercased local
  // used only for the REVERSIBLE_STATUSES membership check. Because `deps()`
  // now derives `matchedCount` from evaluating the real filter against the
  // live document, a regression that pins the lowercased value instead would
  // make this filter fail to match a mixed-case live row, permanently losing
  // the fence for that row — this test fails if that regression reappears.
  it('given a mixed-case provider status (e.g. Involve returns "Rejected") > still reverses successfully', async () => {
    const conversion = completedConversion({ conversion_status: 'Rejected' });
    const d = deps(conversion);
    const result = await reverseCompletedPurchaseConversion(
      conversion,
      d as never,
    );
    expect(d.removed).toHaveLength(1);
    expect(result.amount).toBe(250);
  });

  // These three tests each diverge the live row from the snapshot on
  // exactly ONE pin, with the row otherwise still nominally 'completed' (not
  // a status/race scenario like the 'quarantined' tests below). Each proves
  // that specific pin is load-bearing: dropping it from the claim filter
  // would let the stale snapshot win the claim anyway, since `matchedCount`
  // is derived from evaluating the real filter against `liveDoc`.
  it('given the frozen amount on the live row differs from the snapshot (the reconciliation planner corrected it) > refuses rather than debiting the stale number', async () => {
    const conversion = completedConversion();
    const liveDoc = { ...conversion, legacy_point_amount: 300 };
    const d = deps(conversion, { liveDoc });
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/fence was lost/i);
    expect(d.removed).toHaveLength(0);
  });

  it('given the payout key on the live row differs from the snapshot (rewritten by the reconciliation planner) > refuses rather than debiting under a stale identity', async () => {
    const conversion = completedConversion();
    const liveDoc = {
      ...conversion,
      legacy_point_payout_key:
        'legacy:purchase:conversion:involve:default:999:rekeyed',
    };
    const d = deps(conversion, { liveDoc });
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/fence was lost/i);
    expect(d.removed).toHaveLength(0);
  });

  it('given the conversion was re-approved on the live row after the snapshot was taken > refuses rather than debiting a re-approved conversion', async () => {
    const conversion = completedConversion(); // snapshot said 'rejected'
    const liveDoc = { ...conversion, conversion_status: 'approved' }; // Involve's authoritative re-ingest flipped it back
    const d = deps(conversion, { liveDoc });
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/fence was lost/i);
    expect(d.removed).toHaveLength(0);
  });

  // 'quarantined' is the reconciliation planner's shared anomaly marker — it
  // is written for unrelated data-integrity holds too (amount/currency
  // mismatches, lineage conflicts, ...), so the status alone can never prove
  // THIS reversal won the claim. Only the reversal key this run itself wrote
  // (or would write) is a valid discriminator.
  it("given a lost claim whose winner carries this reversal's own key > resumes and still removes the frozen amount", async () => {
    const conversion = completedConversion();
    const key = legacyPurchaseReversalKey(conversion);
    // The live row already lost the race to a concurrent claim: its status
    // no longer matches the filter (matchedCount derives to 0), and it now
    // carries the SAME reversal key this run would compute (same conversion
    // identity => same deterministic key).
    const liveDoc = {
      ...conversion,
      legacy_point_reconciliation_status: 'quarantined',
      legacy_point_reversal_key: key,
    };
    const d = deps(conversion, { liveDoc });
    const result = await reverseCompletedPurchaseConversion(
      conversion,
      d as never,
    );
    expect(d.removed).toHaveLength(1);
    expect(result.amount).toBe(250);
  });

  it('given a lost claim whose winner carries a different or missing reversal key > refuses, and never debits', async () => {
    const conversion = completedConversion();
    const liveDoc = {
      ...conversion,
      legacy_point_reconciliation_status: 'quarantined',
      legacy_point_reversal_key:
        'legacy:purchase:reversal:conversion:involve:default:unrelated-hold',
    };
    const d = deps(conversion, { liveDoc });
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/fence was lost/i);
    expect(d.removed).toHaveLength(0);
  });

  // The row can vanish entirely between the lost claim and the fence
  // re-check (e.g. a hard delete). `winner` is then `null`; the optional
  // chain on `winner?.legacy_point_reversal_key` must fail closed rather than
  // throwing an unrelated TypeError or, worse, silently proceeding.
  it('given the row was deleted between the claim and the fence re-check > refuses, and never debits', async () => {
    const conversion = completedConversion();
    const liveDoc = {
      ...conversion,
      legacy_point_reconciliation_status: 'quarantined',
    };
    const d = deps(conversion, { liveDoc, winner: null });
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/fence was lost/i);
    expect(d.removed).toHaveLength(0);
  });

  // Proves the "retryable state" claim is actually true: a caller that
  // re-fetches the live row after a crash between the claim and the debit
  // sees it already quarantined under this reversal's own key, and must be
  // able to resume the debit rather than being told "it never paid out".
  it("given the live snapshot is already quarantined by this reversal's own key > resumes the debit instead of refusing as unpaid", async () => {
    const base = completedConversion();
    const key = legacyPurchaseReversalKey(base);
    const conversion = {
      ...base,
      legacy_point_reconciliation_status: 'quarantined',
      legacy_point_reversal_key: key,
    };
    // A real claim filter requires status 'completed', so re-attempting it
    // against an already-quarantined live row naturally derives matchedCount
    // 0 (liveDoc defaults to `conversion` itself here).
    const d = deps(conversion);
    const result = await reverseCompletedPurchaseConversion(
      conversion,
      d as never,
    );
    expect(d.removed).toHaveLength(1);
    expect(result.amount).toBe(250);
  });
});
