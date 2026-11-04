import {
  formatAccesstradeLinksOnOtherRowsReport,
  runAccesstradeLinksOnOtherRowsAudit,
  selectAccesstradeLinksOnOtherRows,
} from '../../scripts/audit-accesstrade-links-on-other-rows';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';

/*
 * #3808: the read-only audit ops runs before the save-path rule ships. A row
 * that is not an AccessTrade programme but holds an AccessTrade link breaks
 * that rule, so those rows must be found first. Only the host is printed.
 */

const ROW_ID = '0123456789abcdef01234567';
const LINK = 'https://atth.me/secret-path?uid=member-42';

describe('selectAccesstradeLinksOnOtherRows (#3808)', () => {
  it('lists a non-AccessTrade row that holds an AccessTrade link, with the fields ops needs', () => {
    expect(
      selectAccesstradeLinksOnOtherRows([
        {
          _id: ROW_ID,
          offer_id: 5030,
          source: 'impact',
          disabled: false,
          status: 'approved',
          tracking_link: LINK,
        },
      ]),
    ).toEqual({
      count: 1,
      rows: [
        {
          _id: ROW_ID,
          offer_id: '5030',
          source: 'impact',
          disabled: false,
          status: 'approved',
          host: 'atth.me',
        },
      ],
    });
  });

  it('never carries the link itself, only its host', () => {
    const summary = selectAccesstradeLinksOnOtherRows([
      { _id: ROW_ID, offer_id: 5030, source: 'impact', tracking_link: LINK },
    ]);
    expect(JSON.stringify(summary)).not.toContain('secret-path');
    expect(JSON.stringify(summary)).not.toContain('member-42');
  });

  it('lists a row with no source field as (missing), because it is not an AccessTrade programme', () => {
    const summary = selectAccesstradeLinksOnOtherRows([
      { _id: ROW_ID, offer_id: 7, tracking_link: LINK },
    ]);
    expect(summary.count).toBe(1);
    expect(summary.rows[0].source).toBe('(missing)');
  });

  it.each([
    ['an AccessTrade row', { source: 'accesstrade', tracking_link: LINK }],
    [
      'an Involve link on an Involve row',
      { source: 'involve', tracking_link: 'https://invl.me/x' },
    ],
    ['a row with no tracking_link', { source: 'impact' }],
    [
      'a tracking_link that is not a string',
      { source: 'impact', tracking_link: 42 },
    ],
  ])('leaves out %s', (_label, row) => {
    expect(
      selectAccesstradeLinksOnOtherRows([{ _id: ROW_ID, offer_id: 1, ...row }]),
    ).toEqual({ count: 0, rows: [] });
  });

  it('counts each flagged row and skips the rest', () => {
    const summary = selectAccesstradeLinksOnOtherRows([
      { _id: ROW_ID, offer_id: 1, source: 'impact', tracking_link: LINK },
      { _id: ROW_ID, offer_id: 2, source: 'accesstrade', tracking_link: LINK },
      {
        _id: ROW_ID,
        offer_id: 3,
        source: 'involve',
        disabled: true,
        tracking_link: LINK,
      },
    ]);
    expect(summary.count).toBe(2);
    expect(
      summary.rows.map((row) => [row.offer_id, row.source, row.disabled]),
    ).toEqual([
      ['1', 'impact', false],
      ['3', 'involve', true],
    ]);
  });
});

describe('runAccesstradeLinksOnOtherRowsAudit (#3808)', () => {
  it('only reads offers, for rows whose source is not accesstrade and whose tracking_link is a string', async () => {
    const calls: { name: string; filter: unknown }[] = [];
    const rows = [
      {
        _id: ROW_ID,
        offer_id: 5030,
        source: 'impact',
        disabled: false,
        status: 'approved',
        tracking_link: LINK,
      },
    ];
    const db: ReadOnlyAuditDb = {
      collection: (name) => ({
        find: (filter) => {
          calls.push({ name, filter });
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

    const summary = await runAccesstradeLinksOnOtherRowsAudit(db);

    expect(summary.count).toBe(1);
    expect(calls).toEqual([
      {
        name: 'offers',
        filter: {
          source: { $ne: 'accesstrade' },
          tracking_link: { $type: 'string' },
        },
      },
    ]);
  });
});

describe('formatAccesstradeLinksOnOtherRowsReport (#3808)', () => {
  it('prints the count and one line per row, with the host and never the link', () => {
    const report = formatAccesstradeLinksOnOtherRowsReport(
      selectAccesstradeLinksOnOtherRows([
        {
          _id: ROW_ID,
          offer_id: 5030,
          source: 'impact',
          disabled: true,
          status: 'approved',
          tracking_link: LINK,
        },
      ]),
    );
    expect(report).toContain('Rows: 1');
    expect(report).toContain(ROW_ID);
    expect(report).toContain('offer_id=5030');
    expect(report).toContain('source=impact');
    expect(report).toContain('disabled=true');
    expect(report).toContain('status=approved');
    expect(report).toContain('host=atth.me');
    expect(report).not.toContain('secret-path');
    expect(report).not.toContain('member-42');
  });
});
