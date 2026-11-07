import {
  parseActivityChanges,
  renderActivityCsv,
  type ActivityExportRow,
} from './admin-activity-export';

const HEADER =
  'id,occurred_at,actor_type,actor_id,actor_label,action,access_kind,entity_type,entity_id,market,summary,changes,metadata,via';

/** The second line of a one-row export (the first is the header). */
function firstDataLine(rows: ActivityExportRow[]): string {
  return renderActivityCsv(rows).split('\n')[1];
}

describe('renderActivityCsv (#3960)', () => {
  it('writes a byte-order mark and the fixed header for an empty export', () => {
    expect(renderActivityCsv([])).toBe('\uFEFF' + HEADER + '\n');
  });

  it('writes a status change with before -> after and the metadata as JSON', () => {
    const line = firstDataLine([
      {
        _id: 'e1',
        occurred_at: new Date('2026-10-20T03:04:05.000Z'),
        actor_type: 'admin',
        actor_id: 'a1',
        actor_label: 'ops@gogocash.co',
        action: 'withdraw.status_changed',
        entity_type: 'withdraw',
        entity_id: 'w1',
        summary: 'Withdraw status pending to rejected',
        metadata: { from: 'pending', to: 'rejected', market: 'TH' },
      },
    ]);

    expect(line).toBe(
      'e1,2026-10-20T03:04:05.000Z,admin,a1,ops@gogocash.co,withdraw.status_changed,write,withdraw,w1,TH,Withdraw status pending to rejected,pending -> rejected,"{""from"":""pending"",""to"":""rejected"",""market"":""TH""}",',
    );
  });

  it('joins changes entries with units, countries and null-to-value transitions', () => {
    const line = firstDataLine([
      {
        _id: 'e2',
        action: 'fee_rate.updated',
        metadata: {
          changes: [
            { field: 'system', from: 5, to: 7, from_unit: '%', to_unit: '%' },
            {
              field: 'withdraw_regions.feeWithdraw',
              country: 'TH',
              from: 20,
              to: 25,
              from_unit: 'THB',
              to_unit: 'THB',
            },
            {
              field: 'withdraw_regions',
              country: 'VN',
              from: null,
              to: { currency: 'VND', feeWithdraw: 0, minimumWithdraw: 0 },
            },
          ],
        },
      },
    ]);

    expect(line).toContain(
      '"system: 5% -> 7%; withdraw_regions.feeWithdraw (TH): 20 THB -> 25 THB; withdraw_regions (VN): (none) -> {""currency"":""VND"",""feeWithdraw"":0,""minimumWithdraw"":0}"',
    );
  });

  it('renders booleans in from and to as text', () => {
    const line = firstDataLine([
      { _id: 'e3', metadata: { from: false, to: true } },
    ]);

    expect(line).toContain(',false -> true,');
  });

  it('joins an array market with one space', () => {
    const line = firstDataLine([
      { _id: 'e4', metadata: { market: ['TH', 'VN'] } },
    ]);

    expect(line).toContain(',TH VN,');
  });

  it('writes read for a read row and write when access_kind is absent', () => {
    expect(
      firstDataLine([{ _id: 'r1', access_kind: 'read', metadata: {} }]),
    ).toContain(',read,');
    expect(firstDataLine([{ _id: 'w1', metadata: {} }])).toContain(',write,');
  });

  // #5706 review r1 L6: the exported access log, which a PDPA request
  // receives, tells the browser agent's reads from the page's. The column is
  // last, so every earlier column keeps its place.
  it('writes webmcp in the last column, via, for a read the browser agent made, and leaves it empty otherwise', () => {
    expect(
      firstDataLine([
        { _id: 'r1', access_kind: 'read', via: 'webmcp', metadata: {} },
      ]),
    ).toBe('r1,,,,,,read,,,,,,,webmcp');
    expect(
      firstDataLine([{ _id: 'r2', access_kind: 'read', metadata: {} }]),
    ).toBe('r2,,,,,,read,,,,,,,');
    for (const via of ['WEBMCP', ' webmcp', 'webmcp, webmcp', ['webmcp'], 1]) {
      expect(
        firstDataLine([{ _id: 'r3', access_kind: 'read', via, metadata: {} }]),
      ).toBe('r3,,,,,,read,,,,,,,');
    }
  });

  it('neutralises a formula-looking summary and a formula-looking actor label', () => {
    const line = firstDataLine([
      {
        _id: 'e5',
        actor_label: '@admin',
        summary: '=HYPERLINK("https://x.test","open")',
        metadata: {},
      },
    ]);

    expect(line).toContain('"\'=HYPERLINK(""https://x.test"",""open"")"');
    expect(line).toContain(",'@admin,");
  });

  it('leaves the changes and metadata cells empty for empty metadata', () => {
    expect(firstDataLine([{ _id: 'e6', metadata: {} }])).toMatch(/,,$/);
  });

  it('caps a long metadata text and marks it as truncated', () => {
    const line = firstDataLine([
      { _id: 'e7', metadata: { blob: 'x'.repeat(40000) } },
    ]);

    expect(line).toContain(' [truncated]');
    expect(line.length).toBeLessThan(32100);
  });

  it('writes one line per row in the order given, and ends the file with a newline', () => {
    const csv = renderActivityCsv([
      { _id: 'newer', metadata: {} },
      { _id: 'older', metadata: {} },
    ]);
    const lines = csv.split('\n');

    expect(lines[1].startsWith('newer,')).toBe(true);
    expect(lines[2].startsWith('older,')).toBe(true);
    expect(csv.endsWith('\n')).toBe(true);
  });

  it('pairs a previous_ key with its next_ key into one clause (#3960)', () => {
    const line = firstDataLine([
      {
        _id: 'e8',
        action: 'withdraw.gogopass_benefit.released',
        metadata: {
          slot: 2,
          previous_status: 'pending',
          next_status: 'released',
        },
      },
    ]);

    expect(line).toContain(',status: pending -> released,');
  });

  it('pairs a previous_ key with the same field name when there is no next_ key (#3960)', () => {
    const line = firstDataLine([
      {
        _id: 'e9',
        action: 'admin_role.changed',
        metadata: {
          email: 'ops@gogocash.co',
          previous_role: 'viewer',
          role: 'support',
        },
      },
    ]);

    expect(line).toContain(',role: viewer -> support,');
  });

  it('pairs previous_ keys with new_ keys, in row order (#3960)', () => {
    const line = firstDataLine([
      {
        _id: 'e10',
        action: 'credit_score.overridden',
        metadata: {
          previous_score: 500,
          new_score: 620,
          previous_tier: 'silver',
          new_tier: 'gold',
          reason: 'fix',
        },
      },
    ]);

    expect(line).toContain(',score: 500 -> 620; tier: silver -> gold,');
  });

  it('renders a bare before and after pair as one clause (#3960)', () => {
    const line = firstDataLine([
      {
        _id: 'e11',
        action: 'conversion.claim_attach',
        metadata: { before: 'held', after: 'approved' },
      },
    ]);

    expect(line).toContain(',held -> approved,');
  });

  it('pairs an _before and _after key under the shared field name, with a null side (#3960)', () => {
    const line = firstDataLine([
      {
        _id: 'e12',
        action: 'brand.grouping.applied',
        metadata: { brand_before: null, brand_after: 'Shopee TH' },
      },
    ]);

    expect(line).toContain(',brand: (none) -> Shopee TH,');
  });

  it('pairs an _before key with the plain field when there is no _after key (#3960)', () => {
    const line = firstDataLine([
      {
        _id: 'e13',
        action: 'offer.cashback_allowed.updated',
        metadata: { cashback_allowed_before: false, cashback_allowed: true },
      },
    ]);

    expect(line).toContain(',cashback_allowed: false -> true,');
  });

  it('drops an already-redacted slip when both sides are equal (#4176 LOW)', () => {
    const line = firstDataLine([
      {
        _id: 'e14',
        action: 'withdraw.slip_updated',
        metadata: {
          previous_slip_file: '[redacted]',
          slip_file: '[redacted]',
          status: 'pending',
        },
      },
    ]);

    expect(line).not.toContain('slip_file:');
    expect(
      parseActivityChanges({
        previous_slip_file: '[redacted]',
        slip_file: '[redacted]',
        status: 'pending',
      }),
    ).toEqual([]);
  });

  it('gives no clause for a key with no partner, so the changes cell stays empty (#3960)', () => {
    expect(
      firstDataLine([
        { _id: 'e15', metadata: { previous_note: 'x', cohort_before: 3 } },
      ]),
    ).toBe(
      'e15,,,,,,write,,,,,,"{""previous_note"":""x"",""cohort_before"":3}",',
    );
  });

  it('pairs from_<f> with to_<f> for a referral attribution repair (#3960)', () => {
    const line = firstDataLine([
      {
        _id: 'e16',
        action: 'referral.attribution_repaired',
        metadata: {
          repair_id: 'r1',
          repair_seq: 1,
          repair_hash: 'h1',
          from_inviter: null,
          to_inviter: '64b000000000000000000c02',
          reason: 'fix',
          subject_ids: ['64b000000000000000000c01', '64b000000000000000000c02'],
        },
      },
    ]);

    expect(line).toContain(',inviter: (none) -> 64b000000000000000000c02,');
  });

  it('pairs from_<f> with to_<f> when an undo puts the inviter back to none (#3960)', () => {
    const line = firstDataLine([
      {
        _id: 'e17',
        action: 'referral.attribution_repair_undone',
        metadata: {
          repair_id: 'r2',
          reverts: 'r1',
          from_inviter: '64b000000000000000000c02',
          to_inviter: null,
        },
      },
    ]);

    expect(line).toContain(',inviter: 64b000000000000000000c02 -> (none),');
  });

  it('pairs each field of a previous record with the row, and skips market (#3960)', () => {
    const metadata = {
      market: ['TH', 'VN'],
      starts_at: '2026-10-28T00:00:00.000Z',
      ends_at: '2026-10-29T00:00:00.000Z',
      enabled: true,
      item_count: 6,
      previous: {
        market: 'TH',
        starts_at: '2026-10-28T00:00:00.000Z',
        ends_at: '2026-10-29T00:00:00.000Z',
        enabled: false,
        item_count: 4,
      },
    };
    const line = firstDataLine([
      {
        _id: 'e18',
        action: 'flash_sale.updated',
        metadata,
      },
    ]);
    const changes = parseActivityChanges(metadata);

    expect(line).toContain('enabled: false -> true');
    expect(line).toContain('item_count: 4 -> 6');
    // Equal window sides are dropped (#4176 LOW); market is never a change.
    expect(changes.map((c) => c.field).sort()).toEqual([
      'enabled',
      'item_count',
    ]);
    expect(changes.some((c) => c.field === 'market')).toBe(false);
    expect(changes.some((c) => c.field === 'starts_at')).toBe(false);
  });

  it('gives no clause for a previous field the row does not have (#3960)', () => {
    const line = firstDataLine([
      {
        _id: 'e19',
        metadata: {
          enabled: true,
          previous: { enabled: false, note: 'old' },
        },
      },
    ]);

    expect(line).toContain(',enabled: false -> true,');
    expect(
      parseActivityChanges({
        enabled: true,
        previous: { enabled: false, note: 'old' },
      }).some((c) => c.field === 'note'),
    ).toBe(false);
  });

  it('drops equal before and after values so a no-op field is not a change (#4176 LOW)', () => {
    expect(
      parseActivityChanges({
        previous: {
          starts_at: '2026-10-28T00:00:00.000Z',
          enabled: false,
        },
        starts_at: '2026-10-28T00:00:00.000Z',
        enabled: true,
      }),
    ).toEqual([
      {
        field: 'enabled',
        country: null,
        before: false,
        after: true,
        before_unit: null,
        after_unit: null,
      },
    ]);
  });

  it('builds the same structured clauses the list returns (#3960)', () => {
    expect(
      parseActivityChanges({
        from: 'pending',
        to: 'rejected',
        market: 'TH',
      }),
    ).toEqual([
      {
        field: null,
        country: null,
        before: 'pending',
        after: 'rejected',
        before_unit: null,
        after_unit: null,
      },
    ]);
    expect(parseActivityChanges({ note: 'summary only' })).toEqual([]);
  });
});
