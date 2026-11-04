import { Types } from 'mongoose';
import {
  formatPurchasePointsOwedCsv,
  formatPurchasePointsOwedJson,
  formatPurchasePointsOwedReport,
  runPurchasePointsOwedAudit,
  validatePointsOwedArgs,
  type OwedListRow,
} from '../../scripts/audit-purchase-points-owed';
import {
  maskAuditId,
  parseReadOnlyAuditArgs,
  ReadOnlyAuditUsageError,
  type ReadOnlyAuditDb,
} from '../../scripts/read-only-audit-cli';
import { legacyPurchasePointKey } from '../tasks/legacy-reward-identity';
import {
  planPurchasePayoutStamp,
  purchaseAwardWindow,
  purchasePointsUnpaidFilter,
} from './purchase-payout-repair';

/*
 * #3100: the read-only audit. Its numbers are checked against fixtures whose
 * expected values are worked out by hand, not copied from its own output.
 */

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-09-19T00:00:00.000Z');
// Ninety days before NOW: the nightly job's reach.
const CUTOFF = new Date(NOW.getTime() - 90 * DAY);
const RECENT = new Date('2026-09-09T00:00:00.000Z');
const MEMBER = '6650a1b2c3d4e5f607182930';
const OTHER = '65b0c0ffee00000000000042';

function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(),
    conversion_id: 987101,
    source: 'involve',
    provider_account: 'th',
    provider_conversion_id: 'p-987101',
    user_id: MEMBER,
    aff_sub1: `user_id:${MEMBER}`,
    currency: 'THB',
    sale_amount: 100,
    payout: 100,
    conversion_status: 'approved',
    offer_name: 'Shop A',
    offer_id: 11,
    lifecycle_occurred_at: RECENT,
    datetime_conversion: RECENT,
    ...over,
  };
}

/** A row the repair has already stamped, with the writer's own key. */
function stamped(over: Record<string, unknown> = {}): Record<string, unknown> {
  const base = row(over);
  return {
    ...base,
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: legacyPurchasePointKey(base),
  };
}

/** A ledger row as the retired job wrote it: an add of a purchase, with no idempotency key. */
function legacyLedgerRow(
  conversionId: number,
  member: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(),
    conversion_id: conversionId,
    user_id: new Types.ObjectId(member),
    point: 100,
    type: 'add',
    action: 'purchase',
    ...over,
  };
}

/** Inside the nightly window (approved 9 Sep 2026, ten days before NOW). */
const INSIDE = [
  // A: payable THB, 125 points, not yet stamped.
  row({
    conversion_id: 987101,
    provider_conversion_id: 'p-987101',
    sale_amount: 125.9,
  }),
  // B: payable THB, 80 points, already stamped ready.
  stamped({
    conversion_id: 987102,
    provider_conversion_id: 'p-987102',
    user_id: OTHER,
    aff_sub1: `user_id:${OTHER}`,
    sale_amount: 80,
  }),
  // C: guest click, nobody to pay.
  row({
    conversion_id: 987103,
    provider_conversion_id: 'p-987103',
    user_id: undefined,
    aff_sub1: 'user_id:guest',
  }),
  // D: aff_sub1 names nobody.
  row({
    conversion_id: 987104,
    provider_conversion_id: 'p-987104',
    user_id: undefined,
    aff_sub1: 'abc',
  }),
  // E: payable USD, priced only with a rate.
  row({
    conversion_id: 987105,
    provider_conversion_id: 'p-987105',
    currency: 'USD',
    sale_amount: 10.9,
  }),
  // F: a GoGoCash reward row, not a purchase.
  row({
    conversion_id: 987106,
    provider_conversion_id: 'p-987106',
    offer_name: 'reward_conversion_quest',
  }),
  // G: quarantined by a person.
  row({
    conversion_id: 987107,
    provider_conversion_id: 'p-987107',
    legacy_point_reconciliation_status: 'quarantined',
  }),
  // H: no provider id, so the repair cannot even stamp it.
  row({ conversion_id: undefined, provider_conversion_id: undefined }),
  // I: stamped under another payout key.
  row({
    conversion_id: 987109,
    provider_conversion_id: 'p-987109',
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: 'legacy:purchase:conversion:other',
  }),
  // J: user_id and aff_sub1 name different members.
  row({
    conversion_id: 987110,
    provider_conversion_id: 'p-987110',
    user_id: MEMBER,
    aff_sub1: `user_id:${OTHER}`,
  }),
];

/** Outside the nightly window: approved before the cutoff, after NOW, or unreadable. */
const OUTSIDE = [
  // K: approved April, older than the window; bought March (Bangkok).
  row({
    conversion_id: 987201,
    provider_conversion_id: 'p-987201',
    lifecycle_occurred_at: new Date('2026-04-01T00:00:00.000Z'),
    datetime_conversion: new Date('2026-03-20T12:00:00.000Z'),
  }),
  // L: approval dated after NOW.
  row({
    conversion_id: 987202,
    provider_conversion_id: 'p-987202',
    lifecycle_occurred_at: new Date('2026-09-25T00:00:00.000Z'),
    datetime_conversion: new Date('2026-09-01T00:00:00.000Z'),
  }),
  // M: no approval time; the purchase date is recent but the nightly job never reads it.
  row({
    conversion_id: 987203,
    provider_conversion_id: 'p-987203',
    lifecycle_occurred_at: null,
    datetime_conversion: new Date('2026-09-10T00:00:00.000Z'),
  }),
  // N: no approval time; the purchase date is old.
  row({
    conversion_id: 987204,
    provider_conversion_id: 'p-987204',
    lifecycle_occurred_at: null,
    datetime_conversion: new Date('2026-02-10T00:00:00.000Z'),
  }),
  // O: bought 31 May 18:00 UTC, which is 1 June in Bangkok.
  row({
    conversion_id: 987205,
    provider_conversion_id: 'p-987205',
    lifecycle_occurred_at: new Date('2026-05-01T00:00:00.000Z'),
    datetime_conversion: new Date('2026-05-31T18:00:00.000Z'),
  }),
  // P: no purchase date at all.
  row({
    conversion_id: 987206,
    provider_conversion_id: 'p-987206',
    lifecycle_occurred_at: new Date('2026-05-15T00:00:00.000Z'),
    datetime_conversion: undefined,
  }),
  // Q: payable USD, priced only with a rate.
  row({
    conversion_id: 987207,
    provider_conversion_id: 'p-987207',
    currency: 'USD',
    sale_amount: 10.9,
    lifecycle_occurred_at: new Date('2026-03-01T00:00:00.000Z'),
    datetime_conversion: new Date('2026-03-02T00:00:00.000Z'),
  }),
];

/** Inside the window, with no refusal the warning counts. */
const INSIDE_CLEAN = [INSIDE[0], INSIDE[1], INSIDE[4], INSIDE[5], INSIDE[6]];

/**
 * A fake of the one read-only facade the audit receives. Records every find.
 * `points` is the retired job's ledger; every find on it returns that ledger.
 */
function fakeDb(
  inside: Record<string, unknown>[],
  outside: Record<string, unknown>[],
  points: Record<string, unknown>[] = [],
) {
  const calls: {
    name: string;
    filter: Record<string, any>;
    projection: Record<string, unknown>;
  }[] = [];
  const db: ReadOnlyAuditDb = {
    collection: (name: string) => ({
      find: (
        filter: Record<string, any>,
        projection: Record<string, unknown>,
      ) => {
        calls.push({ name, filter, projection });
        const rows =
          name === 'points'
            ? points
            : JSON.stringify(filter).includes('$nor')
              ? outside
              : inside;
        return {
          [Symbol.asyncIterator]: async function* () {
            yield* rows;
          },
          toArray: async () => rows,
        } as never;
      },
      countDocuments: async () => 0,
    }),
  };
  return { db, calls };
}

describe('purchase-points-owed audit > the two reads', () => {
  it('given one run > then it reads conversions exactly twice, inside and then outside the nightly window', async () => {
    const { db, calls } = fakeDb(INSIDE, OUTSIDE);
    await runPurchasePointsOwedAudit(db, { now: NOW });

    const reads = calls.filter((call) => call.name === 'conversions');
    expect(reads).toHaveLength(2);
    expect(reads[0].filter).toEqual({
      $and: [
        purchasePointsUnpaidFilter(),
        purchaseAwardWindow({ now: NOW, windowDays: 90 }),
      ],
    });
    expect(reads[1].filter).toEqual({
      $and: [
        purchasePointsUnpaidFilter(),
        { $nor: [purchaseAwardWindow({ now: NOW, windowDays: 90 })] },
      ],
    });
  });

  it('given the window > then its cutoff is exactly ninety days before now', async () => {
    const { db, calls } = fakeDb([], []);
    await runPurchasePointsOwedAudit(db, { now: NOW });

    const cutoff = calls[0].filter.$and[1].$or[0].lifecycle_occurred_at.$gte;
    expect(cutoff).toEqual(new Date(NOW.getTime() - 90 * DAY));
    expect(cutoff).toEqual(CUTOFF);
  });
});

describe('purchase-points-owed audit > inside the nightly window', () => {
  it('given the fixtures > then it counts owed, payable, members, points, refusals and stamped rows by hand', async () => {
    const { db } = fakeDb(INSIDE, []);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.inside).toMatchObject({
      rows: 10,
      payable: 3,
      members: 2,
      points_due: 205,
      usd_rows_without_rate: 1,
      stamped_ready: 1,
    });
    expect(summary.inside.refused).toEqual({
      guest: 1,
      no_member: 1,
      not_a_purchase: 1,
      quarantined: 1,
      no_conversion_identity: 1,
      stale_stamp: 1,
      member_conflict: 1,
    });
  });

  it('given the nightly log line > then nightly_log_count is the unstamped inside rows the repair would stamp', async () => {
    const { db } = fakeDb(INSIDE, []);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    // A, C, D, E, F and J are unstamped and stampable. G is quarantined, H has
    // no provider id, and B and I are already at ready.
    expect(summary.inside.nightly_log_count).toBe(6);
  });

  it('given a row with no provider id > then the repair throws on it, so the audit must count it as not stampable', () => {
    expect(() => planPurchasePayoutStamp(INSIDE[7], NOW)).toThrow();
  });

  it('given USD rows and a rate > then they are priced as the classifier prices them', async () => {
    const { db } = fakeDb(INSIDE, []);
    const { summary } = await runPurchasePointsOwedAudit(db, {
      now: NOW,
      thbPerUsd: 35,
    });

    expect(summary.thb_per_usd).toBe(35);
    expect(summary.inside.points_due).toBe(586);
    expect(summary.inside.usd_rows_without_rate).toBe(0);
  });

  it('given no rate > then USD rows add nothing to the points and are counted as needing one', async () => {
    const { db } = fakeDb(INSIDE, []);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.thb_per_usd).toBeNull();
    expect(summary.inside.usd_rows_without_rate).toBe(1);
    expect(summary.inside.points_due).toBe(205);
  });

  it('given refusals other than paid, not_a_purchase and quarantined > then the report says the nightly job skips and counts them', async () => {
    const { db } = fakeDb(INSIDE, []);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });
    const text = formatPurchasePointsOwedReport(summary);

    expect(text).toContain(
      'The nightly job skips and counts them by reason, so they no longer stop other payouts',
    );
    expect(text).toContain(
      '5 purchase(s) inside the nightly window cannot be paid as stored',
    );
    expect(text).toContain('docs/runbooks/3100-purchase-points-owed.md');
  });

  it('given no such refusal > then the report does not carry the warning', async () => {
    const { db } = fakeDb(INSIDE_CLEAN, []);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.inside.refused).toEqual({
      not_a_purchase: 1,
      quarantined: 1,
    });
    expect(formatPurchasePointsOwedReport(summary)).not.toContain(
      'The nightly job skips and counts them by reason',
    );
  });
});

describe('purchase-points-owed audit > outside the nightly window', () => {
  it('given the fixtures > then it splits older, future and unreadable approvals, and counts the points', async () => {
    const { db } = fakeDb([], OUTSIDE);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.outside).toMatchObject({
      rows: 7,
      payable: 7,
      members: 1,
      points_due: 600,
      usd_rows_without_rate: 1,
      stamped_ready: 0,
      older_than_window: 5,
      future_dated: 1,
      unreadable_date: 1,
      refused: {},
    });
  });

  it('given no approval time but an old purchase date > then the row counts as older than the window', async () => {
    const { db } = fakeDb([], [OUTSIDE[3]]);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.outside.older_than_window).toBe(1);
    expect(summary.outside.unreadable_date).toBe(0);
  });

  it('given no approval time and a recent purchase date > then the row counts as unreadable, because the nightly job never reads it', async () => {
    const { db } = fakeDb([], [OUTSIDE[2]]);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.outside.unreadable_date).toBe(1);
    expect(summary.outside.older_than_window).toBe(0);
  });

  it('given purchases in several months > then by_purchase_month uses the Bangkok calendar month of the purchase date', async () => {
    const { db } = fakeDb([], OUTSIDE);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    // O was bought at 18:00 UTC on 31 May, so it lands in June in Bangkok.
    expect(summary.outside.by_purchase_month).toEqual({
      '2026-02': { rows: 1, points_due: 100 },
      '2026-03': { rows: 2, points_due: 100 },
      '2026-06': { rows: 1, points_due: 100 },
      '2026-09': { rows: 2, points_due: 200 },
      unknown: { rows: 1, points_due: 100 },
    });
  });

  it('given a rate > then the outside USD row is priced and its month picks the points up', async () => {
    const { db } = fakeDb([], OUTSIDE);
    const { summary } = await runPurchasePointsOwedAudit(db, {
      now: NOW,
      thbPerUsd: 35,
    });

    expect(summary.outside.points_due).toBe(981);
    expect(summary.outside.usd_rows_without_rate).toBe(0);
    expect(summary.outside.by_purchase_month['2026-03']).toEqual({
      rows: 2,
      points_due: 481,
    });
  });
});

describe('purchase-points-owed audit > personal data', () => {
  it('given a default run > then the text and the JSON carry no conversion id, member id or aff_sub1', async () => {
    const { db } = fakeDb(INSIDE, OUTSIDE);
    const { summary } = await runPurchasePointsOwedAudit(db, {
      now: NOW,
      thbPerUsd: 35,
    });
    const text = formatPurchasePointsOwedReport(summary);
    const json = formatPurchasePointsOwedJson(summary);

    for (const out of [text, json]) {
      expect(out).not.toContain(MEMBER);
      expect(out).not.toContain(OTHER);
      // The report explains the `user_id:` prefix in words; a value after it is what leaks.
      expect(out).not.toMatch(/user_id:[0-9a-fA-F]{24}/);
      expect(out).not.toContain('user_id:guest');
      expect(out).not.toContain('aff_sub1');
      expect(out).not.toContain('987101');
      expect(out).not.toContain('987201');
    }
  });

  it('given --list > then the member column is masked and the full member id appears nowhere', async () => {
    const { db } = fakeDb(INSIDE, OUTSIDE);
    const { list } = await runPurchasePointsOwedAudit(db, {
      now: NOW,
      keepList: true,
    });
    const csv = formatPurchasePointsOwedCsv(list);

    expect(csv).toContain(maskAuditId(MEMBER));
    expect(maskAuditId(MEMBER)).toBe('...182930');
    expect(csv).not.toContain(MEMBER);
    expect(csv).not.toContain(OTHER);
  });

  it('given --list > then refused rows have an empty member cell', async () => {
    const { db } = fakeDb(INSIDE, []);
    const { list } = await runPurchasePointsOwedAudit(db, {
      now: NOW,
      keepList: true,
    });
    const lines = formatPurchasePointsOwedCsv(list).split('\n');
    const header = lines[0].split(',');
    const memberAt = header.indexOf('member');
    const guest = lines.find(
      (line) => line.split(',')[header.indexOf('verdict')] === 'guest',
    );

    expect(header).toEqual([
      'bucket',
      'verdict',
      'conversion_id',
      'source',
      'member',
      'shop',
      'approved_at',
      'purchase_date',
      'currency',
      'sale_amount',
      'points_due',
      'stamped_ready',
    ]);
    expect(guest).toBeDefined();
    expect(guest!.split(',')[memberAt]).toBe('');
  });

  it('given --list > then one row per scanned purchase, both buckets', async () => {
    const { db } = fakeDb(INSIDE, OUTSIDE);
    const { list } = await runPurchasePointsOwedAudit(db, {
      now: NOW,
      keepList: true,
    });
    const rows: OwedListRow[] = list;

    expect(rows).toHaveLength(INSIDE.length + OUTSIDE.length);
    expect(rows.filter((r) => r.bucket === 'inside')).toHaveLength(
      INSIDE.length,
    );
  });
});

describe("purchase-points-owed audit > the retired job's ledger", () => {
  it('given a purchase with a matching legacy points row > then it is legacy_point_exists, not payable', async () => {
    const paid = row({
      conversion_id: 987301,
      provider_conversion_id: 'p-987301',
    });
    const { db } = fakeDb([paid], [], [legacyLedgerRow(987301, MEMBER)]);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.inside.payable).toBe(0);
    expect(summary.inside.points_due).toBe(0);
    expect(summary.inside.refused).toEqual({ legacy_point_exists: 1 });
  });

  it('#3100 slice 3 > given a matching balance-only purchase credit > then it is legacy_point_exists too, as the payout itself treats it', async () => {
    const paid = row({
      conversion_id: 987305,
      provider_conversion_id: 'p-987305',
    });
    const { db, calls } = fakeDb(
      [paid],
      [],
      [
        legacyLedgerRow(987305, MEMBER, {
          action: 'purchase_balance_only',
          idempotency_key: 'legacy:purchase:conversion:involve:default:p-other',
        }),
      ],
    );
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.inside.payable).toBe(0);
    expect(summary.inside.refused).toEqual({ legacy_point_exists: 1 });
    const ledgerRead = calls.find((call) => call.name === 'points');
    expect(ledgerRead?.filter.action).toEqual({
      $in: ['purchase', 'purchase_balance_only'],
    });
  });

  it('given a ledger row for another member, or one that is not an add of a purchase > then the purchase stays payable', async () => {
    const paid = row({
      conversion_id: 987302,
      provider_conversion_id: 'p-987302',
    });
    const ledger = [
      legacyLedgerRow(987302, OTHER),
      legacyLedgerRow(987302, MEMBER, { type: 'remove' }),
    ];
    const { db } = fakeDb([paid], [], ledger);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.inside.payable).toBe(1);
    expect(summary.inside.refused).toEqual({});
  });

  it('given a purchase with no ledger row > then it stays payable', async () => {
    const unpaid = row({
      conversion_id: 987303,
      provider_conversion_id: 'p-987303',
    });
    const { db } = fakeDb([unpaid], [], []);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(summary.inside.payable).toBe(1);
    expect(summary.inside.refused).toEqual({});
  });

  it('given a legacy-paid purchase inside the window > then the report counts it as a refusal the nightly job skips', async () => {
    const paid = row({
      conversion_id: 987304,
      provider_conversion_id: 'p-987304',
    });
    const { db } = fakeDb([paid], [], [legacyLedgerRow(987304, MEMBER)]);
    const { summary } = await runPurchasePointsOwedAudit(db, { now: NOW });

    expect(formatPurchasePointsOwedReport(summary)).toContain(
      'The nightly job skips and counts them by reason',
    );
  });

  it('given 450 purchases > then the ledger is read in pages of 200, one $in query per page, not once per purchase', async () => {
    const many = Array.from({ length: 450 }, (_, i) =>
      row({
        conversion_id: 990000 + i,
        provider_conversion_id: `p-${990000 + i}`,
      }),
    );
    const { db, calls } = fakeDb(many, []);
    await runPurchasePointsOwedAudit(db, { now: NOW });

    const ledgerReads = calls.filter((call) => call.name === 'points');
    expect(ledgerReads).toHaveLength(3);
    expect(ledgerReads[0].filter.conversion_id.$in).toEqual(
      expect.arrayContaining([990000, '990000']),
    );
  });
});

describe('purchase-points-owed audit > spreadsheet safety', () => {
  it.each(['=', '+', '-', '@'])(
    'given a shop name that starts with %s > then its CSV cell is prefixed with a quote, so a spreadsheet keeps it as text',
    async (lead) => {
      const shop = row({
        conversion_id: 987401,
        provider_conversion_id: 'p-987401',
        offer_name: `${lead}2+3`,
      });
      const { db } = fakeDb([shop], []);
      const { list } = await runPurchasePointsOwedAudit(db, {
        now: NOW,
        keepList: true,
      });
      const lines = formatPurchasePointsOwedCsv(list).split('\n');
      const header = lines[0].split(',');
      const cells = lines[1].split(',');

      expect(cells[header.indexOf('shop')]).toBe(`'${lead}2+3`);
    },
  );

  it('given an ordinary shop name > then its CSV cell is unchanged', async () => {
    const { db } = fakeDb([row({ offer_name: 'Shop A' })], []);
    const { list } = await runPurchasePointsOwedAudit(db, {
      now: NOW,
      keepList: true,
    });
    const lines = formatPurchasePointsOwedCsv(list).split('\n');
    const header = lines[0].split(',');

    expect(lines[1].split(',')[header.indexOf('shop')]).toBe('Shop A');
  });
});

describe('purchase-points-owed audit > read-only arguments', () => {
  it('given --apply > then the shared parser refuses it before any connection', () => {
    expect(() => parseReadOnlyAuditArgs(['--apply'])).toThrow(
      ReadOnlyAuditUsageError,
    );
  });

  it('given a rate that is not a number, or is zero > then validate refuses it', () => {
    expect(() =>
      validatePointsOwedArgs(
        parseReadOnlyAuditArgs(['--thb-per-usd=abc'], ['thb-per-usd']),
      ),
    ).toThrow();
    expect(() =>
      validatePointsOwedArgs(
        parseReadOnlyAuditArgs(['--thb-per-usd=0'], ['thb-per-usd']),
      ),
    ).toThrow();
  });

  it('given a positive rate > then validate accepts it', () => {
    expect(() =>
      validatePointsOwedArgs(
        parseReadOnlyAuditArgs(['--thb-per-usd=35'], ['thb-per-usd']),
      ),
    ).not.toThrow();
  });
});
