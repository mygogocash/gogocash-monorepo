import {
  formatCashbackDisallowedReport,
  parseOfferOption,
  runCashbackDisallowedAudit,
  summariseCashbackDisallowed,
} from '../../scripts/audit-cashback-disallowed-offers';
import {
  describeMongoTarget,
  formatMinor,
  maskAuditId,
  parseReadOnlyAuditArgs,
  ReadOnlyAuditUsageError,
  redactSecrets,
  type ReadOnlyAuditDb,
} from '../../scripts/read-only-audit-cli';

/*
 * #2874 / #3118: the dry run the owner reads before flipping
 * `cashback_allowed`. It must say which programmes are still live in the app,
 * which are guarded already, which manual links wrap them, how many purchases
 * are waiting on them, and which reports still need confirming on Involve.
 */

const ROW_5030 = '0123456789abcdef01234567';
const KNOWN = [
  {
    source: 'involve',
    offer_id: 5030,
    label: 'Shopee TH - KOL',
    evidence: 'x',
    confirmed: true,
  },
  {
    source: 'involve',
    offer_id: 9999,
    label: 'Gone',
    evidence: 'y',
    confirmed: true,
  },
];
const REPORTED = {
  source: 'involve',
  offer_id: 4648,
  label: 'Lazada TH',
  evidence: 'z',
  confirmed: false,
};

describe('summariseCashbackDisallowed (#2874)', () => {
  it('flags a known programme that is live and unflagged as the first action', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN,
      offers: [
        {
          _id: ROW_5030,
          source: 'involve',
          offer_id: 5030,
          offer_name: 'Shopee TH (KOL) - CPS',
          status: 'approved',
        },
      ],
      manualOffers: [],
      conversions: [
        { source: 'involve', offer_id: 5030, conversion_status: 'pending' },
        { offer_id: 5030, conversion_status: 'Pending ' },
        { source: 'involve', offer_id: 5030, conversion_status: 'paid' },
      ],
    });
    const row = summary.rows.find((r) => r.offer_id === 5030)!;
    expect(row).toMatchObject({
      state: 'live_unflagged',
      live: true,
      cashback_allowed: 'unset',
      row_id: ROW_5030,
      conversions_by_status: { pending: 2, approved: 1 },
    });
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

  it('matches a legacy Involve row that has no source field', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN.slice(0, 1),
      offers: [{ offer_id: 5030, cashback_allowed: false }],
      manualOffers: [],
      conversions: [],
    });
    expect(summary.rows[0].state).toBe('guarded');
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
    expect(summary.confirmation_needed).toBe(false);
  });

  it('treats cashback_allowed true like unset: still unflagged', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN.slice(0, 1),
      offers: [{ source: 'involve', offer_id: 5030, cashback_allowed: true }],
      manualOffers: [],
      conversions: [],
    });
    expect(summary.rows[0]).toMatchObject({
      state: 'live_unflagged',
      cashback_allowed: 'true',
    });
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

  it('keeps an unconfirmed #3118 report out of the owner commands until it is confirmed', () => {
    const summary = summariseCashbackDisallowed({
      known: [REPORTED],
      offers: [
        {
          _id: '0123456789abcdef0123abcd',
          source: 'involve',
          offer_id: 4648,
          status: 'approved',
        },
      ],
      manualOffers: [],
      conversions: [],
    });
    expect(summary.action_needed).toBe(false);
    expect(summary.confirmation_needed).toBe(true);
    const report = formatCashbackDisallowedReport(summary);
    expect(report).toContain('[reported, NOT confirmed]');
    expect(report).toMatch(/Reported but not confirmed \(#3118\)/);
    expect(report).not.toMatch(/^ {2}Owner commands/m);
  });

  it('prints the owner command keyed by _id, but never runs it', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN.slice(0, 1),
      offers: [
        {
          _id: ROW_5030,
          source: 'involve',
          offer_id: 5030,
          status: 'approved',
        },
      ],
      manualOffers: [],
      conversions: [],
    });
    const report = formatCashbackDisallowedReport(summary);
    expect(report).toContain('LIVE IN APP');
    expect(report).toContain(
      `db.offers.updateOne({ _id: ObjectId('${ROW_5030}') }, { $set: { cashback_allowed: false } })`,
    );
    expect(report).toMatch(/NOT run by this script/);
  });

  it('never prints an _id it cannot vouch for as code', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN.slice(0, 1),
      offers: [
        {
          _id: "x') }); db.dropDatabase(); ({ _id: ObjectId('y",
          source: 'involve',
          offer_id: 5030,
        },
      ],
      manualOffers: [],
      conversions: [],
    });
    const report = formatCashbackDisallowedReport(summary);
    expect(report).not.toContain('dropDatabase');
    expect(report).toContain('no readable _id');
  });

  it('says there is nothing to flag when everything is guarded', () => {
    const summary = summariseCashbackDisallowed({
      known: KNOWN.slice(0, 1),
      offers: [{ source: 'involve', offer_id: 5030, cashback_allowed: false }],
      manualOffers: [],
      conversions: [],
    });
    expect(formatCashbackDisallowedReport(summary)).toContain(
      'Nothing to flag',
    );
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
    expect(JSON.stringify(calls[0].filter)).toContain(
      '{"cashback_allowed":false}',
    );
  });
});

describe('parseOfferOption', () => {
  it('accepts source:id and refuses anything else', () => {
    expect(parseOfferOption('involve:4406')).toMatchObject({
      source: 'involve',
      offer_id: 4406,
      confirmed: true,
    });
    expect(() => parseOfferOption('involve:abc')).toThrow(
      ReadOnlyAuditUsageError,
    );
  });
});

describe('read-only audit CLI plumbing', () => {
  it.each(['--apply', '--write', '--flip', '--set', '--confirm-target=x'])(
    'refuses %s',
    (flag) => {
      expect(() => parseReadOnlyAuditArgs([flag])).toThrow(
        ReadOnlyAuditUsageError,
      );
    },
  );

  it('accepts --dry-run as a no-op and collects declared options', () => {
    expect(
      parseReadOnlyAuditArgs(
        [
          '--dry-run',
          '--json',
          '--offer=involve:1',
          '--offer=optimise:2',
          '--list',
        ],
        ['offer'],
        ['list'],
      ),
    ).toMatchObject({
      json: true,
      values: { offer: ['involve:1', 'optimise:2'] },
      flags: new Set(['list']),
    });
  });

  it('refuses an unknown argument', () => {
    expect(() => parseReadOnlyAuditArgs(['--nope'])).toThrow(/Unknown/);
  });

  it('describes a Mongo target by hosts and database only', () => {
    expect(
      describeMongoTarget(
        'mongodb+srv://reader:s3cr3t@Cluster0.example.net/gogocash?retryWrites=true',
      ),
    ).toEqual({ hosts: ['cluster0.example.net'], database: 'gogocash' });
    // An unescaped '@' after the host would leave a credential in the "host".
    expect(describeMongoTarget('mongodb://u:p@h/db?x=a@b')).toBeNull();
    expect(describeMongoTarget('postgres://h/db')).toBeNull();
  });

  it('redacts the URI and its credentials, raw and decoded, from an error', () => {
    const uri = 'mongodb://reader:p%40ss%3Aword@h1:27017/db';
    const out = redactSecrets(
      `MongoServerError: auth failed for reader with p@ss:word at ${uri}`,
      uri,
    );
    expect(out).not.toContain('p@ss:word');
    expect(out).not.toContain('p%40ss%3Aword');
    expect(out).not.toContain(uri);
  });

  it('formats integer minor units exactly and masks ids', () => {
    expect(formatMinor(7000)).toBe('70.00');
    expect(formatMinor(-5)).toBe('-0.05');
    expect(formatMinor(3504)).toBe('35.04');
    expect(maskAuditId('68bf99fed9667685c1637607')).toBe('...637607');
    expect(maskAuditId('abc')).toBe('abc');
  });
});
