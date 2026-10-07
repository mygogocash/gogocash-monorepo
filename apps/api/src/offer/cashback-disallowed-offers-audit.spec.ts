import {
  formatCashbackDisallowedReport,
  runCashbackDisallowedAudit,
  summariseCashbackDisallowed,
} from '../../scripts/audit-cashback-disallowed-offers';
import {
  parseReadOnlyAuditArgs,
  ReadOnlyAuditUsageError,
  type ReadOnlyAuditDb,
} from '../../scripts/read-only-audit-cli';

/*
 * #2874: the dry run the owner reads before flipping `cashback_allowed` on
 * Involve 5030. It must say which known-disallowed programmes are still live in
 * the app, which are guarded already, which manual links wrap them, and how
 * many purchases are waiting on them.
 */

const KNOWN = [
  {
    source: 'involve',
    offer_id: 5030,
    label: 'Shopee TH - KOL',
    evidence: 'x',
  },
  { source: 'involve', offer_id: 9999, label: 'Gone', evidence: 'y' },
];

describe('summariseCashbackDisallowed (#2874)', () => {
  it('flags a known programme that is live and unflagged as the first action', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN,
      offers: [
        {
          source: 'involve',
          offer_id: 5030,
          offer_name: 'Shopee TH (KOL) - CPS',
          status: 'approved',
        },
      ],
      manualOffers: [],
      conversions: [
        { source: 'involve', offer_id: 5030, conversion_status: 'pending' },
        { source: 'involve', offer_id: 5030, conversion_status: 'Pending ' },
        { source: 'involve', offer_id: 5030, conversion_status: 'paid' },
      ],
    });
    const row = summary.rows.find((r) => r.offer_id === 5030)!;
    expect(row.state).toBe('live_unflagged');
    expect(row.live).toBe(true);
    expect(row.cashback_allowed).toBe('unset');
    // #3107: paid is preserved (not folded to approved).
    expect(row.conversions_by_status).toEqual({ pending: 2, paid: 1 });
    expect(summary.action_needed).toBe(true);
    expect(summary.rows.find((r) => r.offer_id === 9999)!.state).toBe(
      'not_found',
    );
  });

  it('reports hidden-but-unflagged separately, because switching it on would bring it back', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN.slice(0, 1),
      offers: [{ source: 'involve', offer_id: 5030, disabled: true }],
      manualOffers: [],
      conversions: [],
    });
    expect(summary.rows[0].state).toBe('hidden_unflagged');
    expect(summary.rows[0].live).toBe(false);
    expect(summary.action_needed).toBe(true);
  });

  it('marks a flagged programme as guarded and also lists flagged rows not on the known list', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN.slice(0, 1),
      offers: [
        { source: 'involve', offer_id: 5030, cashback_allowed: false },
        { source: 'optimise', offer_id: 77, cashback_allowed: false },
      ],
      manualOffers: [],
      conversions: [],
    });
    expect(summary.rows.map((r) => [r.offer_id, r.state, r.known])).toEqual([
      [5030, 'guarded', true],
      [77, 'guarded', false],
    ]);
    expect(summary.action_needed).toBe(false);
  });

  it('lists a manual link that wraps a disallowed programme and is not flagged itself', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN.slice(0, 1),
      offers: [{ source: 'involve', offer_id: 5030, cashback_allowed: false }],
      manualOffers: [
        { source: 'manual', offer_id: 40001, provider_offer_id: 5030 },
        {
          source: 'manual',
          offer_id: 40002,
          provider_offer_id: 5030,
          cashback_allowed: false,
        },
      ],
      conversions: [],
    });
    expect(summary.manual_wrappers).toEqual([
      expect.objectContaining({ offer_id: 40001, state: 'live_unflagged' }),
      expect.objectContaining({ offer_id: 40002, state: 'guarded' }),
    ]);
    expect(summary.action_needed).toBe(true);
  });

  it('prints the owner command but never runs it', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN.slice(0, 1),
      offers: [{ source: 'involve', offer_id: 5030, status: 'approved' }],
      manualOffers: [],
      conversions: [],
    });
    const report = formatCashbackDisallowedReport(summary);
    expect(report).toContain('LIVE IN APP');
    expect(report).toContain(
      "db.offers.updateOne({ source: 'involve', offer_id: 5030 }, { $set: { cashback_allowed: false } })",
    );
    expect(report).toMatch(/not run by this script/i);
  });
});

describe('runCashbackDisallowedAudit', () => {
  it('only reads, and asks for the known ids plus every flagged row', async () => {
    const calls: { name: string; filter: unknown }[] = [];
    const db: ReadOnlyAuditDb = {
      collection: (name) => ({
        find: (filter) => {
          calls.push({ name, filter });
          const rows =
            name === 'offers' &&
            JSON.stringify(filter).includes('"source":{"$ne":"manual"}')
              ? [{ source: 'involve', offer_id: 5030, status: 'approved' }]
              : [];
          return Object.assign(
            (async function* () {
              yield* rows;
            })(),
            { toArray: async () => rows },
          );
        },
        countDocuments: async () => 0,
      }),
    };
    const summary = await runCashbackDisallowedAudit(db, {
      known: KNOWN.slice(0, 1),
    });
    expect(summary.rows[0].state).toBe('live_unflagged');
    expect(calls.map((c) => c.name).sort()).toEqual([
      'conversions',
      'offers',
      'offers',
    ]);
  });
});

describe('parseReadOnlyAuditArgs', () => {
  it.each(['--apply', '--write', '--flip', '--confirm-target=x'])(
    'refuses %s',
    (flag) => {
      expect(() => parseReadOnlyAuditArgs([flag])).toThrow(
        ReadOnlyAuditUsageError,
      );
    },
  );

  it('accepts --dry-run as a no-op and collects declared value options', () => {
    expect(
      parseReadOnlyAuditArgs(
        ['--dry-run', '--json', '--offer=involve:1', '--offer=optimise:2'],
        ['offer'],
      ),
    ).toMatchObject({
      json: true,
      values: { offer: ['involve:1', 'optimise:2'] },
    });
  });

  it('refuses an unknown argument', () => {
    expect(() => parseReadOnlyAuditArgs(['--nope'])).toThrow(/Unknown/);
  });
});
