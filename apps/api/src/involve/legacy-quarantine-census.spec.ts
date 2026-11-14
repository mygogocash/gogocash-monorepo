import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  HELD_FILTER,
  buildCensusReport,
  classifyTagShape,
  runLegacyQuarantineCensus,
  type CensusDb,
} from './legacy-quarantine-census';

// Every tag and id here is invented. None belongs to a real member.
const LINKED = 'tmn.66000000011';
const FOUND = 'tmn.66000000012';
const MISSING = 'tmn.66000000013';
const OTHER = 'abc.66000000014';
const USER = 'user_id:0000000000000000000000a1';
const SHORT = 'tmn.6600000001';

let seq = 0;
/**
 * A row held once, so the partner word is still in
 * `raw.original_conversion_status`: tag, conversion date, createdAt, that
 * word, payout, currency.
 */
function row(
  tag: unknown,
  conv?: string,
  created?: string,
  word?: string,
  payout = 1,
  currency = 'THB',
) {
  seq += 1;
  return {
    _id: `ffffffffffffffffffffff${String(seq).padStart(2, '0')}`,
    aff_sub1: tag,
    datetime_conversion: conv ? new Date(conv) : undefined,
    createdAt: created ? new Date(created) : undefined,
    raw: word === undefined ? undefined : { original_conversion_status: word },
    payout,
    currency,
  };
}

/**
 * A legacy `tmn.` row in the shape the ingest really stores. It is held three
 * times (activation, attribution, activation again), and each hold copies the
 * status it finds, which is `quarantined` after the first. The partner's word
 * is gone from the row, and a held row never gets `partner_status`.
 */
const held = (
  tag: string,
  conv: string,
  created: string,
  payout?: number,
  currency?: string,
) => ({
  ...row(tag, conv, created, undefined, payout, currency),
  raw: {
    original_conversion_status: 'quarantined',
    original_flag_reason: 'unattributed_manual_link',
    activation_unresolved: true,
  },
});

const ROWS = [
  // 23:30Z on 31 Dec is January in Bangkok, but months are UTC: 2025-12.
  row(LINKED, '2025-12-31T23:30Z', '2026-10-25T03:00Z', 'approved', 100.5),
  // 1 ms before the cutoff. 24.958 is cut to 2495, never rounded to 2496.
  row(LINKED, '2026-01-03', '2026-10-27T16:59:59.999Z', 'paid', 24.958, 'thb'),
  // Exactly the cutoff (28 Oct 00:00 Bangkok). 1.15 x 100 is 114.99999999999999.
  row(FOUND, '2026-01-05', '2026-10-27T17:00Z', 'approved', 1.15),
  row(FOUND, '2026-01-06', '2026-10-28T10:00Z', 'pending'),
  row(MISSING, '2025-11-10', '2026-10-24', 'approved', 0.1),
  row(MISSING, '2025-11-11', '2026-10-24', 'approved', 0.2),
  row(MISSING, '2025-11-12', '2026-10-24', ' APPROVED ', 2.5, 'USD'),
  row(OTHER, '2025-10-02', '2026-10-24', 'cancelled'),
  row(USER, '2026-01-02', '2026-11-01', 'weird_word'),
  // No partner word at all: not stored, and not a tmn. tag.
  row('', undefined, undefined),
  row(SHORT, '2025-12-15', '2026-10-24', 'reversed'),
  // The real stored shape of a legacy tmn. row: the partner status is not
  // stored. These carry a payout, which must stay out of the money line.
  held(LINKED, '2026-01-04', '2026-10-25T03:00Z', 10),
  held(FOUND, '2026-02-01', '2026-10-28T10:00Z', 20),
  held(MISSING, '2026-02-02', '2026-10-24', 30, 'USD'),
  // A tmn. row with no partner word at all is not stored either.
  row(MISSING, '2026-02-03', '2026-10-24'),
];
const LINKS = { found: new Set([LINKED, FOUND]), linked: new Set([LINKED]) };

describe('classifyTagShape', () => {
  it.each([
    ['tmn plus 11 digits with spaces', 'tmn_11_digits', ` ${LINKED} `],
    ['tmn plus 12 digits', 'other', 'tmn.660000000011'],
    ['upper-case TMN', 'other', 'TMN.66000000011'],
    ['user_id with nothing after it', 'other', 'user_id:'],
    ['a number', 'blank', 42],
  ])('reads %s as %s', (_label, shape, tag) => {
    expect(classifyTagShape(tag)).toBe(shape);
  });
});

describe('buildCensusReport', () => {
  it('gives exact counts per bucket for fixture rows', () => {
    expect(buildCensusReport(ROWS, LINKS)).toEqual({
      total: 15,
      created_cutoff: '2026-10-27T17:00:00.000Z',
      by_created_period: { before_cutoff: 10, from_cutoff: 4, unknown: 1 },
      by_period_month_status: {
        'before_cutoff/2025-10/rejected': 1,
        'before_cutoff/2025-11/approved': 3,
        'before_cutoff/2025-12/approved': 1,
        'before_cutoff/2025-12/rejected': 1,
        'before_cutoff/2026-01/not_stored': 1,
        'before_cutoff/2026-01/paid': 1,
        'before_cutoff/2026-02/not_stored': 2,
        'from_cutoff/2026-01/approved': 1,
        'from_cutoff/2026-01/other': 1,
        'from_cutoff/2026-01/pending': 1,
        'from_cutoff/2026-02/not_stored': 1,
        'unknown/unknown/not_stored': 1,
      },
      by_tag_shape: {
        tmn_11_digits: 11,
        other_letters_11_digits: 1,
        user_id_form: 1,
        blank: 1,
        other: 1,
      },
      tmn: {
        distinct_tags: 3,
        distinct_tags_found: 2,
        distinct_tags_linked: 1,
        status_not_stored_rows: 4,
        approved_or_paid: {
          'linked rows': 2,
          'linked payout_minor THB': 12545,
          'unlinked rows': 4,
          'unlinked payout_minor THB': 145,
          'unlinked payout_minor USD': 250,
        },
        approved_or_paid_note:
          'The partner status is not stored for 4 of 11 tmn rows, so the approved or paid money line cannot be computed from the database. It counts only the rows that store one.',
      },
    });
  });

  describe('a partner status the database does not hold', () => {
    const report = (...rows: ReturnType<typeof row>[]) =>
      buildCensusReport(rows, LINKS);

    it('reads a legacy row held more than once as not stored, never as other', () => {
      const result = report(
        held(LINKED, '2026-01-03', '2026-10-25', 50),
        held(MISSING, '2026-01-04', '2026-10-25', 60, 'USD'),
      );
      expect(result.by_period_month_status).toEqual({
        'before_cutoff/2026-01/not_stored': 2,
      });
      expect(result.tmn.status_not_stored_rows).toBe(2);
    });

    it('never shows an empty money line alone', () => {
      const result = report(held(LINKED, '2026-01-03', '2026-10-25', 50));
      expect(result.tmn.approved_or_paid).toEqual({});
      expect(result.tmn.approved_or_paid_note).toContain(
        'not stored for 1 of 1 tmn rows',
      );
      expect(result.tmn.approved_or_paid_note).toContain(
        'cannot be computed from the database',
      );
    });

    it('keeps a not-stored payout out of the money line and still counts a stored word', () => {
      const result = report(
        held(LINKED, '2026-01-03', '2026-10-25', 50),
        row(LINKED, '2026-01-04', '2026-10-25', 'approved', 7),
      );
      expect(result.tmn.approved_or_paid).toEqual({
        'linked rows': 1,
        'linked payout_minor THB': 700,
      });
      expect(result.tmn.status_not_stored_rows).toBe(1);
    });

    it('adds no note when every tmn row stores its status, even if none is approved', () => {
      const result = report(
        row(LINKED, '2026-01-03', '2026-10-25', 'pending'),
        row(MISSING, '2026-01-04', '2026-10-25', 'cancelled'),
      );
      expect(result.tmn).toMatchObject({
        status_not_stored_rows: 0,
        approved_or_paid: {},
      });
      expect(result.tmn).not.toHaveProperty('approved_or_paid_note');
    });
  });

  const TAGS = [LINKED, FOUND, MISSING, OTHER, USER, SHORT];
  const SECRETS = [
    ...TAGS,
    ...TAGS.map((tag) => tag.slice(-11)),
    ...ROWS.map((r) => r._id),
  ];
  /** The secrets found in a report, and any run of 9 digits or a 24-hex id. */
  const leaksIn = (report: unknown): string[] => {
    const json = JSON.stringify(report);
    const found = SECRETS.filter((secret) => json.includes(secret));
    return /\d{9,}|[0-9a-f]{24}/i.test(json) ? [...found, 'an id run'] : found;
  };

  it('holds no tag, no phone digits and no _id', () => {
    expect(leaksIn(buildCensusReport(ROWS, LINKS))).toEqual([]);
  });

  it('has a leak check that can fail', () => {
    for (const leak of [LINKED, '66000000011', ROWS[0]._id, 123456789012]) {
      expect(leaksIn({ leak })).not.toEqual([]);
    }
  });
});

describe('runLegacyQuarantineCensus', () => {
  type Call = { collection: string; filter: unknown; [key: string]: unknown };
  const calls: Call[] = [];
  /** Offers `find` only, so any write method is a TypeError. Answers are canned. */
  const db = (data: Record<string, unknown[]>): CensusDb => ({
    collection: (name) => ({
      find: (filter, projection) => {
        calls.push({ collection: name, filter, projection });
        return { toArray: async () => (data[name] ?? []) as never };
      },
    }),
  });

  it('only reads, in chunks, and joins tags to linked users', async () => {
    const accounts = [
      { _id: 'acc-1', buyerId: LINKED },
      { _id: 'acc-2', buyerId: FOUND },
    ];
    const users = [{ mycashback_linked_ids: ['acc-1', 'acc-elsewhere'] }];
    const report = await runLegacyQuarantineCensus(
      db({ conversions: ROWS, usermycashbacks: accounts, users }),
      2,
    );
    expect(report).toMatchObject({
      filter: HELD_FILTER,
      tmn: {
        distinct_tags: 3,
        distinct_tags_found: 2,
        distinct_tags_linked: 1,
        status_not_stored_rows: 4,
      },
    });
    expect(calls.map((call) => call.collection)).toEqual([
      'conversions',
      'usermycashbacks',
      'users',
      'usermycashbacks',
      'users',
    ]);
    expect(calls[0]).toMatchObject({
      filter: HELD_FILTER,
      projection: { _id: 0 },
    });
    expect(calls[1].filter).toEqual({ buyerId: { $in: [LINKED, FOUND] } });
    expect(calls[2].filter).toEqual({
      'mycashback_linked_ids.0': { $exists: true },
      mycashback_linked_ids: { $in: ['acc-1', 'acc-2'] },
    });
    expect(calls[3].filter).toEqual({ buyerId: { $in: [MISSING] } });
  });

  it('filters on the reason the ingest writes', () => {
    const ingest = readFileSync(
      join(__dirname, 'conversion-ingest.service.ts'),
      'utf8',
    );
    expect(ingest).toContain(
      `const ACTIVATION_RECEIPT_UNRESOLVED_REASON = '${HELD_FILTER.flag_reason}';`,
    );
  });
});
