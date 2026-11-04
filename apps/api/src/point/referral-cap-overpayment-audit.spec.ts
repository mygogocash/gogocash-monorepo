import {
  accumulateReferralCapOverpayment,
  emptyReferralCapOverpaymentSummary,
  formatReferralCapReport,
  runReferralCapOverpaymentAudit,
  type ReferralCapAuditDb,
  type ReferralPayoutAuditRow,
  type SourceConversionAuditRow,
} from '../../scripts/audit-referral-cap-overpayment';
import {
  parseReadOnlyAuditArgs,
  ReadOnlyAuditUsageError,
} from '../../scripts/read-only-audit-cli';
import { loadOfferMaxCapIndex } from 'src/withdraw/conversion-offer-identity.util';

/*
 * #2847: the read-only count the owner asked for before the fix ships. The
 * money logic is here, so it is what gets tested: which paid bonuses count as
 * overpaid, by how much, and in which currency, under main's Max cap rule
 * (#2837 / D1: a cap of 0 or below is Off, so the global limit applies).
 */

const CUTOFF = new Date('2026-07-26T16:02:40.000Z');
const POST = new Date('2026-09-01T00:00:00.000Z');
const PRE = new Date('2026-07-01T00:00:00.000Z');

const OFFERS = [
  { offer_id: 101, source: 'involve', max_cap: 50 },
  { offer_id: 102, source: 'involve', max_cap: 0 },
  { offer_id: 103, source: 'involve', max_cap: 2 },
  { offer_id: 104, source: 'involve', max_cap: null },
];

async function summarise(
  rows: { payout: ReferralPayoutAuditRow; source?: SourceConversionAuditRow }[],
) {
  const sources = rows.flatMap((row) => (row.source ? [row.source] : []));
  const offerMaxCaps = await loadOfferMaxCapIndex(
    { find: () => ({ lean: async () => OFFERS }) },
    sources,
  );
  return accumulateReferralCapOverpayment(
    emptyReferralCapOverpaymentSummary(),
    {
      payouts: rows.map((row) => row.payout),
      conversionsById: new Map(
        sources.map((source) => [String(source.conversion_id), source]),
      ),
      offerMaxCaps,
      cutoff: CUTOFF,
    },
  );
}

let nextId = 1;
/** A paid bonus and the partner purchase that earned it. */
function paid(
  over: {
    payout?: Partial<ReferralPayoutAuditRow>;
    source?: Partial<SourceConversionAuditRow>;
  } = {},
) {
  const id = nextId++;
  return {
    payout: {
      source_conversion_id: id,
      source_payout_key: `legacy:purchase:conversion:${id}`,
      // 2,000 raw at a 30% fee, under the global safety limit.
      source_net_cashback: 1400,
      percent: 15,
      // 15% of the uncapped 1,400 — what the defect paid.
      bonus_amount: 210,
      ...over.payout,
    },
    source: {
      conversion_id: id,
      legacy_point_payout_key: `legacy:purchase:conversion:${id}`,
      offer_id: 101,
      source: 'involve',
      currency: 'THB',
      datetime_conversion: POST,
      ...over.source,
    } as SourceConversionAuditRow,
  };
}

describe('accumulateReferralCapOverpayment', () => {
  it("counts the issue's example: paid 210 where 7.50 was owed", async () => {
    const summary = await summarise([paid()]);

    expect(summary.overpaid).toEqual({
      THB: {
        count: 1,
        paid_minor: 21000,
        owed_minor: 750,
        overpaid_minor: 20250,
      },
    });
    expect(summary.overpaid_zero_cap).toEqual({});
    expect(summary.payouts_scanned).toBe(1);
  });

  it('leaves out everything the defect could not have touched', async () => {
    const summary = await summarise([
      // Manual click: the cap snapshot was always used.
      paid({
        source: {
          catalog_offer_source: 'manual',
          catalog_max_cap: 50,
          offer_id: 101,
        },
      }),
      // Before the cutoff nobody is capped, so the full net was right.
      paid({ source: { datetime_conversion: PRE } }),
      // SEC-9: no purchase date, but first stored before the cutoff.
      paid({ source: { datetime_conversion: undefined, createdAt: PRE } }),
      // Shop with no numeric Max cap: the safety limit applied, correctly.
      paid({ source: { offer_id: 104 } }),
      // Shop not in the catalogue: no cap of its own.
      paid({ source: { offer_id: 999 } }),
      // Already paid on the capped amount.
      paid({ payout: { bonus_amount: 7.5 } }),
    ]);

    expect(summary.overpaid).toEqual({});
    expect(summary.overpaid_zero_cap).toEqual({});
    expect(summary).toMatchObject({
      payouts_scanned: 6,
      manual_source: 1,
      before_cutoff: 2,
      no_shop_cap: 2,
      not_overpaid: 1,
    });
  });

  it('judges an undated purchase as the wallet does (SEC-9): capped when neither time is readable', async () => {
    const summary = await summarise([
      paid({ source: { datetime_conversion: undefined } }),
    ]);
    expect(summary.before_cutoff).toBe(0);
    expect(summary.overpaid.THB).toMatchObject({ count: 1, owed_minor: 750 });
  });

  /*
   * #2837 / D1: a shop Max cap of 0 is Off. The friend's net carries the global
   * safety limit (already inside source_net_cashback), so the audit has no shop
   * cap for it: it is not overpaid and is counted under no_shop_cap.
   */
  it('a shop with a Max cap of 0 is Off: not overpaid, and counted as having no shop cap', async () => {
    const summary = await summarise([paid({ source: { offer_id: 102 } })]);

    expect(summary.overpaid).toEqual({});
    expect(summary.overpaid_zero_cap).toEqual({});
    expect(summary.no_shop_cap).toBe(1);
  });

  it('measures the cap defect only, on the net the payout recorded', async () => {
    // Paid 4.50 on a 30 net (the fee was higher then); owed is 15% of min(30, 50).
    const summary = await summarise([
      paid({ payout: { source_net_cashback: 30, bonus_amount: 4.5 } }),
    ]);
    expect(summary.overpaid).toEqual({});
    expect(summary.not_overpaid).toBe(1);
  });

  it("values the owed bonus at the row's own rate, not today's", async () => {
    // An operator ran the programme at 10%: owed is 10% of 50 = 5.00.
    const summary = await summarise([
      paid({ payout: { percent: 10, bonus_amount: 140 } }),
    ]);
    expect(summary.overpaid.THB).toMatchObject({
      owed_minor: 500,
      overpaid_minor: 13500,
    });
  });

  it('counts an inviter-ceiling payout by what it exceeded', async () => {
    // The per-payout ceiling (100) cut the 210 down, but 7.50 was owed.
    const summary = await summarise([paid({ payout: { bonus_amount: 100 } })]);
    expect(summary.overpaid.THB.overpaid_minor).toBe(9250);
  });

  it('keeps currencies apart and sums in minor units, exactly', async () => {
    const usd = (bonus: number) =>
      paid({
        source: { currency: 'usd', offer_id: 103 },
        payout: { source_net_cashback: 2.331, bonus_amount: bonus },
      });
    // 15% of min(2.331, 2) = 0.30 owed on each.
    const summary = await summarise([usd(0.35), usd(0.35), usd(0.35), paid()]);

    expect(summary.overpaid.USD).toEqual({
      count: 3,
      paid_minor: 105,
      owed_minor: 90,
      overpaid_minor: 15,
    });
    expect(summary.overpaid.THB.count).toBe(1);
  });

  it('reports raw-payout-era bonuses on their own line, never as overpayment', async () => {
    const summary = await summarise([
      paid({ payout: { source_net_cashback: undefined, bonus_amount: 200 } }),
      paid({ payout: { source_net_cashback: null, bonus_amount: 100 } }),
    ]);
    expect(summary.overpaid).toEqual({});
    expect(summary.raw_basis_at_capped_shop).toEqual({
      THB: { count: 2, paid_minor: 30000 },
    });
  });

  it('counts a payout it cannot tie to its purchase instead of guessing', async () => {
    const orphan = paid();
    const mismatched = paid();
    mismatched.source.legacy_point_payout_key = 'legacy:purchase:other';
    const unvalued = paid({ payout: { bonus_amount: Number.NaN } });

    const summary = await summarise([
      { payout: orphan.payout },
      mismatched,
      unvalued,
    ]);

    expect(summary.source_missing).toBe(2);
    expect(summary.unvalued).toBe(1);
    expect(summary.overpaid).toEqual({});
  });
});

describe('runReferralCapOverpaymentAudit', () => {
  it('reads in batches — one purchases query and one offers query per batch — and never writes', async () => {
    const rows = Array.from({ length: 501 }, () => paid());
    const calls: Record<string, Record<string, unknown>[]> = {};
    const collection = (name: string, docs: Record<string, unknown>[]) => ({
      find: (filter: Record<string, unknown>) => {
        (calls[name] ??= []).push(filter);
        const matched =
          name === 'conversions'
            ? docs.filter((doc) =>
                (
                  (filter.conversion_id as { $in: unknown[] }).$in ?? []
                ).includes(doc.conversion_id),
              )
            : docs;
        return {
          toArray: async () => matched,
          async *[Symbol.asyncIterator]() {
            yield* matched;
          },
        };
      },
    });
    const collections: Record<string, ReturnType<typeof collection>> = {
      referralpayouts: collection(
        'referralpayouts',
        rows.map((row) => row.payout),
      ),
      conversions: collection(
        'conversions',
        rows.map((row) => row.source as Record<string, unknown>),
      ),
      offers: collection('offers', OFFERS),
    };
    const db: ReferralCapAuditDb = {
      collection: (name) => collections[name] as never,
    };

    const summary = await runReferralCapOverpaymentAudit(db, {
      cutoff: CUTOFF,
    });

    expect(summary.payouts_scanned).toBe(501);
    expect(summary.overpaid.THB.count).toBe(501);
    expect(summary.overpaid.THB.overpaid_minor).toBe(501 * 20250);
    expect(calls.referralpayouts).toHaveLength(1);
    expect(calls.conversions).toHaveLength(2);
    expect(calls.offers).toHaveLength(2);
    // The facade it is handed has no way to write.
    expect(Object.keys(collections.conversions)).toEqual(['find']);
  });
});

describe('formatReferralCapReport', () => {
  it('prints exact 2 dp totals, reports no 0-cap overpayment now that 0 is Off, and no ids', async () => {
    const summary = await summarise([
      paid(),
      paid({ source: { offer_id: 102 } }),
    ]);
    const text = formatReferralCapReport(summary);

    expect(text).toContain(
      'OVERPAID (shop cap above 0) THB: 1 bonus(es), paid 210.00, owed 7.50, overpaid 202.50',
    );
    expect(text).toContain('OVERPAID (shop cap 0): none');
    expect(text).not.toContain('OVERPAID (shop cap 0) THB');
    expect(text).not.toMatch(/legacy:purchase/);
  });
});

describe('the CLI refuses anything that could write', () => {
  it.each(['--apply', '--write', '--fix=all', '--confirm', '--backfill'])(
    'refuses %s: there is no apply mode',
    (flag) => {
      expect(() => parseReadOnlyAuditArgs([flag])).toThrow(
        ReadOnlyAuditUsageError,
      );
      expect(() => parseReadOnlyAuditArgs([flag])).toThrow(/read-only/);
    },
  );

  it('refuses an unknown flag such as --clawback', () => {
    expect(() => parseReadOnlyAuditArgs(['--clawback'])).toThrow(
      ReadOnlyAuditUsageError,
    );
  });

  it('accepts --dry-run as a no-op and --json for machine output', () => {
    expect(parseReadOnlyAuditArgs(['--dry-run', '--json'])).toMatchObject({
      json: true,
      help: false,
    });
  });
});
