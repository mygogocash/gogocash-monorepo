import {
  renderActivityCsv,
  type ActivityExportRow,
} from './admin-activity-export';

const HEADER =
  'id,occurred_at,actor_type,actor_id,actor_label,action,access_kind,entity_type,entity_id,market,summary,changes,metadata';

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
      'e1,2026-10-20T03:04:05.000Z,admin,a1,ops@gogocash.co,withdraw.status_changed,write,withdraw,w1,TH,Withdraw status pending to rejected,pending -> rejected,"{""from"":""pending"",""to"":""rejected"",""market"":""TH""}"',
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
});
