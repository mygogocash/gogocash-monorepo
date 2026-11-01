import {
  PARTNER_LINK_FIELDS,
  flaggedPartnerLinkFields,
  formatPartnerTrackingLinksReport,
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
