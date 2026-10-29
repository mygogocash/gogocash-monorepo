import {
  ARCHIVE_PROJECTIONS,
  ARCHIVE_ROW_KEYS,
  archiveMonthBounds,
  archiveSha256,
  partnerArchiveObjectKey,
  previousArchiveMonth,
  readPartnerRereadArchiveMonth,
  serializeArchiveRows,
  toArchiveRows,
  verifyArchiveText,
} from './partner-reread-archive';

/**
 * #3110: the monthly archive of orders, taps and missing-order claims keeps
 * the member id and nothing else about the person: no name, email, phone,
 * address or the partner's raw payload.
 */
describe('partner-reread-archive (#3110)', () => {
  const MEMBER = '65f0c0ffee0000000000abcd';

  it('bounds a month from its first instant to the first instant of the next', () => {
    expect(archiveMonthBounds('2026-02')).toEqual({
      start: new Date('2026-02-01T00:00:00.000Z'),
      endExclusive: new Date('2026-03-01T00:00:00.000Z'),
      startDate: '2026-02-01',
      endDate: '2026-02-28',
    });
    expect(archiveMonthBounds('2026-12').endExclusive).toEqual(
      new Date('2027-01-01T00:00:00.000Z'),
    );
    expect(() => archiveMonthBounds('2026-13')).toThrow('INVALID_COHORT');
  });

  it('keeps only allowlisted fields, so no contact data or raw payload reaches the file', () => {
    const rows = toArchiveRows('2026-06', {
      conversions: [
        {
          _id: 'c1',
          user_id: { toString: () => MEMBER },
          conversion_id: 9001,
          offer_id: 77,
          conversion_status: 'approved',
          source: 'involve',
          datetime_conversion: new Date('2026-06-03T04:05:06.000Z'),
          currency: 'THB',
          sale_amount: 1200.5,
          payout: 36,
          email: 'member@example.com',
          phone: '+66800000000',
          raw: { aff_sub2: 'secret' },
        },
      ],
      taps: [
        {
          _id: 't1',
          user_id: MEMBER,
          partner: 'involve',
          result: 'success',
          occurred_at: new Date('2026-06-02T00:00:00.000Z'),
          client_version: '2.3.4',
        },
      ],
      claims: [
        {
          _id: 'm1',
          user_id: MEMBER,
          status: 'under_review',
          purchase_date: new Date('2026-06-01T10:00:00.000Z'),
          customer: { name: 'Somchai', phone: '0800000000' },
          orderId: 'SHOPEE-ORDER-1',
        },
      ],
    });

    expect(rows).toEqual([
      {
        kind: 'conversion',
        month: '2026-06',
        record_id: 'c1',
        member_id: MEMBER,
        status: 'approved',
        partner: 'involve',
        occurred_at: '2026-06-03T04:05:06.000Z',
        conversion_id: 9001,
        offer_id: 77,
        currency: 'THB',
        sale_amount: 1200.5,
        payout: 36,
      },
      {
        kind: 'tracking_tap',
        month: '2026-06',
        record_id: 't1',
        member_id: MEMBER,
        status: 'success',
        partner: 'involve',
        occurred_at: '2026-06-02T00:00:00.000Z',
      },
      {
        kind: 'claim',
        month: '2026-06',
        record_id: 'm1',
        member_id: MEMBER,
        status: 'under_review',
        partner: null,
        occurred_at: '2026-06-01T10:00:00.000Z',
      },
    ]);
    for (const row of rows) {
      for (const key of Object.keys(row)) {
        expect(ARCHIVE_ROW_KEYS).toContain(key);
      }
    }
    expect(JSON.stringify(rows)).not.toMatch(
      /example\.com|\+66|0800000000|Somchai|secret|SHOPEE-ORDER/,
    );
  });

  it('reads a legacy Involve row with no source as Involve, and a missing date as null', () => {
    const [row] = toArchiveRows('2026-06', {
      conversions: [{ _id: 'c2', user_id: null, conversion_status: 'pending' }],
      taps: [],
      claims: [],
    });
    expect(row).toMatchObject({
      partner: 'involve',
      member_id: null,
      occurred_at: null,
      conversion_id: null,
      sale_amount: null,
    });
  });

  it('a claim filed with only the text purchase date keeps that date', () => {
    const [row] = toArchiveRows('2026-06', {
      conversions: [],
      taps: [],
      claims: [{ _id: 'm2', user_id: MEMBER, purchaseDate: '2026-06-15' }],
    });
    expect(row.occurred_at).toBe('2026-06-15T00:00:00.000Z');
  });

  describe('verifyArchiveText (the restore check)', () => {
    const good = toArchiveRows('2026-06', {
      conversions: [{ _id: 'c1', user_id: MEMBER, conversion_status: 'paid' }],
      taps: [{ _id: 't1', user_id: MEMBER, result: 'failure' }],
      claims: [{ _id: 'm1', user_id: MEMBER, status: 'pending' }],
    });
    const text = good.map((row) => JSON.stringify(row)).join('\n') + '\n';

    it('counts every row by kind when the file reads back cleanly', () => {
      expect(verifyArchiveText(text, '2026-06')).toEqual({
        ok: true,
        counts: { conversion: 1, tracking_tap: 1, claim: 1 },
        problems: [],
      });
    });

    it('flags a broken line, a wrong month, an unknown kind and any extra field', () => {
      const bad = [
        '{not json',
        JSON.stringify({ ...good[0], month: '2026-07' }),
        JSON.stringify({ ...good[1], kind: 'wallet' }),
        JSON.stringify({ ...good[2], phone: '0800000000' }),
        JSON.stringify({ ...good[0], record_id: '' }),
      ].join('\n');

      const result = verifyArchiveText(bad, '2026-06');

      expect(result.ok).toBe(false);
      expect(result.problems).toEqual([
        'line 1: not valid JSON',
        'line 2: month 2026-07 is not 2026-06',
        'line 3: unknown kind',
        'line 4: unexpected field phone',
        'line 5: missing record_id',
      ]);
      // A problem names the field, never the value that was found in it.
      expect(result.problems.join(' ')).not.toContain('0800000000');
    });
  });
});

/**
 * #3110 slice 2: the monthly upload reads the same rows as the script, names
 * one month in the archive bucket, and checks what it stored.
 */
describe('monthly upload helpers (#3110 slice 2)', () => {
  const MEMBER = '65f0c0ffee0000000000abcd';

  type ReadCall = {
    name: string;
    filter: Record<string, unknown>;
    projection: Record<string, 1>;
    sort?: Record<string, 1>;
    limit?: number;
  };

  /** A fake of the one read path: records each find, sort and limit. */
  function fakeArchiveDb(
    rowsByCollection: Record<string, Record<string, unknown>[]> = {},
  ) {
    const reads: ReadCall[] = [];
    const db = {
      collection: (name: string) => ({
        find: (
          filter: Record<string, unknown>,
          options: { projection: Record<string, 1> },
        ) => {
          const read: ReadCall = {
            name,
            filter,
            projection: options.projection,
          };
          reads.push(read);
          return {
            sort: (sort: Record<string, 1>) => {
              read.sort = sort;
              return {
                limit: (limit: number) => {
                  read.limit = limit;
                  return {
                    toArray: async () => rowsByCollection[name] ?? [],
                  };
                },
              };
            },
          };
        },
      }),
    };
    return { db, reads };
  }

  it('names the calendar month before the one now falls in, in UTC', () => {
    expect(previousArchiveMonth(new Date('2026-11-01T00:00:00.000Z'))).toBe(
      '2026-10',
    );
    // 05:15 Bangkok on 1 Nov is 22:15 UTC on 31 Oct.
    expect(previousArchiveMonth(new Date('2026-10-31T22:15:00.000Z'))).toBe(
      '2026-09',
    );
    expect(previousArchiveMonth(new Date('2027-01-02T00:00:00.000Z'))).toBe(
      '2026-12',
    );
  });

  it('names one month in the archive bucket, and refuses a month that is not one', () => {
    expect(partnerArchiveObjectKey('2026-10')).toBe(
      'partner-reread-archive/2026-10.ndjson',
    );
    expect(() => partnerArchiveObjectKey('2026-13')).toThrow('INVALID_COHORT');
  });

  it('writes one JSON line per row with one trailing newline, and nothing for no rows', () => {
    expect(serializeArchiveRows([])).toBe('');

    const rows = toArchiveRows('2026-06', {
      conversions: [{ _id: 'c1', user_id: MEMBER, conversion_status: 'paid' }],
      taps: [{ _id: 't1', user_id: MEMBER, result: 'failure' }],
      claims: [],
    });
    const body = serializeArchiveRows(rows);

    expect(body.slice(0, -1).split('\n')).toEqual(
      rows.map((row) => JSON.stringify(row)),
    );
    expect(body.endsWith('\n') && !body.endsWith('\n\n')).toBe(true);
    expect(verifyArchiveText(body, '2026-06')).toEqual({
      ok: true,
      counts: { conversion: 1, tracking_tap: 1, claim: 0 },
      problems: [],
    });
  });

  it('hashes the body with SHA-256 as UTF-8', () => {
    expect(archiveSha256('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('reads one month with the script filters and projections, sorted by _id, one row above the limit', async () => {
    const { db, reads } = fakeArchiveDb({
      conversions: [{ _id: 'c1' }],
      tracking_taps: [{ _id: 't1' }, { _id: 't2' }],
      missionorders: [],
    });

    const result = await readPartnerRereadArchiveMonth(db, '2026-06');

    const start = new Date('2026-06-01T00:00:00.000Z');
    const endExclusive = new Date('2026-07-01T00:00:00.000Z');
    expect(reads).toEqual([
      {
        name: 'conversions',
        filter: { datetime_conversion: { $gte: start, $lt: endExclusive } },
        projection: ARCHIVE_PROJECTIONS.conversions,
        sort: { _id: 1 },
        limit: 50_001,
      },
      {
        name: 'tracking_taps',
        filter: { occurred_at: { $gte: start, $lt: endExclusive } },
        projection: ARCHIVE_PROJECTIONS.tracking_taps,
        sort: { _id: 1 },
        limit: 50_001,
      },
      {
        name: 'missionorders',
        filter: {
          $or: [
            { purchase_date: { $gte: start, $lt: endExclusive } },
            {
              purchase_date: { $in: [null] },
              purchaseDate: { $gte: '2026-06-01', $lt: '2026-07-01' },
            },
          ],
        },
        projection: ARCHIVE_PROJECTIONS.missionorders,
        sort: { _id: 1 },
        limit: 50_001,
      },
    ]);
    expect(result.found).toEqual({ conversions: 1, taps: 2, claims: 0 });
    expect(result.tooMany).toEqual([]);
    expect(result.rows).toHaveLength(3);
  });

  it('names a collection with more than the limit in tooMany, instead of cutting it off', async () => {
    const conversions = Array.from({ length: 50_001 }, (_, index) => ({
      _id: `c${index}`,
    }));
    const { db } = fakeArchiveDb({ conversions });

    const result = await readPartnerRereadArchiveMonth(db, '2026-06');

    expect(result.found.conversions).toBe(50_001);
    expect(result.tooMany).toEqual(['conversions']);
  });
});
