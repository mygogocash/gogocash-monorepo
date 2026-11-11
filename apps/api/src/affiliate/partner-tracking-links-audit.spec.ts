import {
  PARTNER_LINK_FIELDS,
  flaggedPartnerLinkFields,
  formatPartnerTrackingLinksReport,
  partnerTrackingHostsInEffect,
  partnerTrackingLinksAuditOutput,
  runPartnerTrackingLinksAudit,
} from '../../scripts/audit-partner-tracking-links';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';

/*
 * #4938 (founder decision D12): the read-only count the founder gets before
 * stored admin links are replaced. Only row ids and field paths leave it,
 * never a link, its host or its query.
 */

const ROW_ID = '0123456789abcdef01234567';
const LINK = 'https://invl.me/secret-path?aff_sub=member-42';
const BANNER_LINKS = ['link_1', 'link_2', 'link_3', 'link_4', 'link_5'];

function fakeDb(rowsByCollection: Record<string, Record<string, unknown>[]>) {
  const calls: { name: string; filter: unknown; projection: unknown }[] = [];
  const db: ReadOnlyAuditDb = {
    collection: (name) => ({
      find: (filter, projection) => {
        calls.push({ name, filter, projection });
        const rows = rowsByCollection[name] ?? [];
        return Object.assign(
          (async function* () {
            yield* rows;
          })(),
          { toArray: async () => rows },
        );
      },
      countDocuments: async () => {
        throw new Error('the audit only reads with find');
      },
    }),
  };
  return { db, calls };
}

describe('PARTNER_LINK_FIELDS (#4938)', () => {
  it('lists every stored admin link field the save paths check', () => {
    expect(PARTNER_LINK_FIELDS).toEqual([
      { collection: 'banners', fields: BANNER_LINKS },
      { collection: 'all_brand_banners', fields: BANNER_LINKS },
      { collection: 'specific_page_banners', fields: BANNER_LINKS },
      { collection: 'landingrailconfigs', fields: ['link'] },
      { collection: 'catalog_banners', fields: ['cta_value'] },
      { collection: 'app_open_popup_sets', fields: ['popups[].link'] },
      { collection: 'floating_widget_sets', fields: ['widgets[].link'] },
      { collection: 'brands', fields: ['support_url'] },
      { collection: 'sponsored_missions', fields: ['destination_url'] },
    ]);
  });
});

describe('flaggedPartnerLinkFields (#4938)', () => {
  it('names each top-level field that holds a partner link', () => {
    expect(
      flaggedPartnerLinkFields(
        { link_1: 'https://shopee.co.th/', link_2: LINK, link_5: 'invl.me/x' },
        BANNER_LINKS,
      ),
    ).toEqual(['link_2', 'link_5']);
  });

  it('names the item inside a list field by its index', () => {
    expect(
      flaggedPartnerLinkFields(
        { popups: [{ link: '' }, { link: 'https://atth.me/x' }] },
        ['popups[].link'],
      ),
    ).toEqual(['popups[1].link']);
  });

  it('names a field the save paths refuse unread: too long, or too many links (#5143)', () => {
    const tooLong = `https://shopee.co.th/flash_sale?q=${'a'.repeat(4100)}`;
    const tooManyLinks = `https://shopee.co.th/?${Array.from(
      { length: 17 },
      (_, index) => `k${index}=//shop${index}.example.org/p`,
    ).join('&')}`;
    expect(
      flaggedPartnerLinkFields(
        {
          link_1: tooLong,
          link_2: tooManyLinks,
          link_3: 'https://shopee.co.th/',
        },
        BANNER_LINKS,
      ),
    ).toEqual(['link_1', 'link_2']);
  });

  it('skips a missing list, a non-object item and an in-app destination', () => {
    expect(
      flaggedPartnerLinkFields({ widgets: [null, 'x', { link: 'quest' }] }, [
        'widgets[].link',
      ]),
    ).toEqual([]);
    expect(
      flaggedPartnerLinkFields({}, ['popups[].link', 'support_url']),
    ).toEqual([]);
  });
});

describe('runPartnerTrackingLinksAudit (#4938)', () => {
  it('reads each listed collection with only _id and its link fields, and counts the rows that hold one', async () => {
    const { db, calls } = fakeDb({
      banners: [
        { _id: ROW_ID, link_3: LINK },
        { _id: 'banner-clean', link_1: 'https://shopee.co.th/' },
      ],
      app_open_popup_sets: [{ _id: 'popup-set', popups: [{ link: LINK }] }],
      brands: [{ _id: 'brand-1', support_url: 'https://sjv.io/x' }],
    });

    const summary = await runPartnerTrackingLinksAudit(db);

    expect(calls.map((call) => call.name)).toEqual(
      PARTNER_LINK_FIELDS.map((entry) => entry.collection),
    );
    expect(calls[0]).toEqual({
      name: 'banners',
      filter: {},
      projection: {
        _id: 1,
        link_1: 1,
        link_2: 1,
        link_3: 1,
        link_4: 1,
        link_5: 1,
      },
    });
    expect(
      calls.find((call) => call.name === 'app_open_popup_sets')?.projection,
    ).toEqual({ _id: 1, 'popups.link': 1 });
    expect(summary.total).toBe(3);
    expect(summary.collections[0]).toEqual({
      collection: 'banners',
      count: 1,
      rows: [{ _id: ROW_ID, fields: ['link_3'] }],
    });
    expect(
      summary.collections.find(
        (entry) => entry.collection === 'app_open_popup_sets',
      ),
    ).toEqual({
      collection: 'app_open_popup_sets',
      count: 1,
      rows: [{ _id: 'popup-set', fields: ['popups[0].link'] }],
    });
    expect(
      summary.collections.find(
        (entry) => entry.collection === 'landingrailconfigs',
      ),
    ).toEqual({ collection: 'landingrailconfigs', count: 0, rows: [] });
  });

  it('never carries a link, its host or its query', async () => {
    const { db } = fakeDb({ banners: [{ _id: ROW_ID, link_1: LINK }] });
    const summary = await runPartnerTrackingLinksAudit(db);
    const printed = `${JSON.stringify(summary)}\n${formatPartnerTrackingLinksReport(summary)}`;
    expect(printed).not.toContain('invl.me');
    expect(printed).not.toContain('secret-path');
    expect(printed).not.toContain('member-42');
  });
});

describe('formatPartnerTrackingLinksReport (#4938)', () => {
  it('prints the total, each collection count, and each row id with its fields', () => {
    const report = formatPartnerTrackingLinksReport({
      total: 1,
      collections: [
        {
          collection: 'banners',
          count: 1,
          rows: [{ _id: ROW_ID, fields: ['link_2'] }],
        },
        { collection: 'brands', count: 0, rows: [] },
      ],
    });
    expect(report).toContain('Rows: 1');
    expect(report).toContain('  banners: 1');
    expect(report).toContain(`    _id=${ROW_ID} fields=link_2`);
    expect(report).toContain('  brands: 0');
    expect(report).toContain('NOT changed by this script.');
  });

  it('says there is nothing to fix when no row holds one', () => {
    expect(
      formatPartnerTrackingLinksReport({ total: 0, collections: [] }),
    ).toContain('Nothing to fix');
  });
});

/*
 * #4938 slice 1 review (L5): the rule reads the *_TRACKING_HOSTS settings of
 * the machine that runs the audit, not production's, so the audit prints the
 * hosts it checked, as hosts only, before the rows.
 */
const HOST_SETTINGS = {
  INVOLVE_TRACKING_HOSTS: 'WWW.Go.Example-Involve.com',
  ACCESSTRADE_TRACKING_HOSTS:
    'https://track.example-at.com/c?token=secret-token, not a host',
};

const HOSTS_BLOCK = [
  "Hosts checked, from this machine's *_TRACKING_HOSTS settings (export production's values first):",
  '  involve_asia: invol.co, invl.me, invl.us, invl.app, invle.co, invl.io, miniurl.app',
  '    + INVOLVE_TRACKING_HOSTS: go.example-involve.com',
  '  accesstrade: atth.me, accesstrade.in.th, accesstrade.co.id, asean-accesstrade.net',
  '    + ACCESSTRADE_TRACKING_HOSTS: track.example-at.com',
  '  optimise: omgt1.com, omguk.com, omgrefer.com',
  '    + OPTIMISE_TRACKING_HOSTS: (none)',
  '  impact: sjv.io, pxf.io, 7eer.net, evyy.net, impact.com',
  '    + IMPACT_TRACKING_HOSTS: (none)',
  "  Also refused on any host: our Impact account's click path.",
].join('\n');

const SUMMARY = {
  total: 1,
  collections: [
    {
      collection: 'banners',
      count: 1,
      rows: [{ _id: ROW_ID, fields: ['link_2'] }],
    },
  ],
};

describe('partnerTrackingHostsInEffect (#4938 review L5)', () => {
  it('lists, per network, the built-in hosts and the hosts its setting adds, as hosts only', () => {
    expect(partnerTrackingHostsInEffect(HOST_SETTINGS)).toEqual([
      {
        network: 'involve_asia',
        setting: 'INVOLVE_TRACKING_HOSTS',
        builtIn: [
          'invol.co',
          'invl.me',
          'invl.us',
          'invl.app',
          'invle.co',
          'invl.io',
          'miniurl.app',
        ],
        fromSetting: ['go.example-involve.com'],
      },
      {
        network: 'accesstrade',
        setting: 'ACCESSTRADE_TRACKING_HOSTS',
        builtIn: [
          'atth.me',
          'accesstrade.in.th',
          'accesstrade.co.id',
          'asean-accesstrade.net',
        ],
        fromSetting: ['track.example-at.com'],
      },
      {
        network: 'optimise',
        setting: 'OPTIMISE_TRACKING_HOSTS',
        builtIn: ['omgt1.com', 'omguk.com', 'omgrefer.com'],
        fromSetting: [],
      },
      {
        network: 'impact',
        setting: 'IMPACT_TRACKING_HOSTS',
        builtIn: ['sjv.io', 'pxf.io', '7eer.net', 'evyy.net', 'impact.com'],
        fromSetting: [],
      },
    ]);
  });
});

describe('partnerTrackingLinksAuditOutput (#4938 review L5)', () => {
  it('prints the hosts checked, then the report', () => {
    expect(
      partnerTrackingLinksAuditOutput(
        SUMMARY,
        partnerTrackingHostsInEffect(HOST_SETTINGS),
        false,
      ),
    ).toBe(`${HOSTS_BLOCK}\n\n${formatPartnerTrackingLinksReport(SUMMARY)}`);
  });

  it('carries the hosts checked in the JSON output', () => {
    const hosts = partnerTrackingHostsInEffect(HOST_SETTINGS);
    expect(
      JSON.parse(partnerTrackingLinksAuditOutput(SUMMARY, hosts, true)),
    ).toEqual({ audit: 'partner-tracking-links', hosts, ...SUMMARY });
  });

  it("never prints a setting's path or query", () => {
    const hosts = partnerTrackingHostsInEffect(HOST_SETTINGS);
    for (const json of [false, true]) {
      const printed = partnerTrackingLinksAuditOutput(SUMMARY, hosts, json);
      expect(printed).not.toContain('secret-token');
      expect(printed).not.toContain('/c?');
    }
  });
});
