import {
  LIVE_SHOP_FILTER,
  parseShopMediaAuditArgs,
  toShopMediaCsv,
} from '../../scripts/audit-shop-media';

describe('audit-shop-media script (#2838)', () => {
  it('defaults to the production admin origin and JSON output', () => {
    expect(parseShopMediaAuditArgs([])).toEqual({
      adminOrigin: 'https://admin.gogocash.co',
      format: 'json',
    });
  });

  it('accepts an admin origin and CSV output', () => {
    expect(
      parseShopMediaAuditArgs([
        '--admin-origin=https://admin-staging.gogocash.co/',
        '--csv',
      ]),
    ).toEqual({
      adminOrigin: 'https://admin-staging.gogocash.co',
      format: 'csv',
    });
  });

  it('is read-only: refuses --apply and any unknown flag', () => {
    expect(() => parseShopMediaAuditArgs(['--apply'])).toThrow(/read-only/);
    expect(() => parseShopMediaAuditArgs(['--confirm-target'])).toThrow(
      /read-only/,
    );
    expect(() => parseShopMediaAuditArgs(['--bogus'])).toThrow(/Unknown/);
    expect(() =>
      parseShopMediaAuditArgs(['--admin-origin=http://admin.example']),
    ).toThrow(/https/);
  });

  it('audits exactly the shops the public API serves', () => {
    expect(LIVE_SHOP_FILTER).toEqual({
      cashback_allowed: { $ne: false },
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
    });
  });

  it('writes CSV with quoted cells', () => {
    const csv = toShopMediaCsv([
      {
        offer_object_id: 'o1',
        offer_id: 4023,
        source: 'involve',
        name: 'Charles & Keith',
        partner_name: 'Charles & Keith (MY) CPS',
        countries: 'Malaysia, "Singapore"',
        missing: ['logo', 'cover'],
        brand_id: null,
        raw_kinds: { 'offer.logo': 'involve_cdn', 'offer.banner': 'empty' },
        admin_offer_url: 'https://admin.gogocash.co/brands/o1',
        next_step: 'upload',
      },
    ]);
    const [header, line] = csv.trim().split('\n');
    expect(header).toBe(
      'offer_id,name,partner_name,countries,source,missing,stored_refs,next_step,admin_offer_url,brand_id',
    );
    expect(line).toBe(
      '4023,"Charles & Keith","Charles & Keith (MY) CPS","Malaysia, ""Singapore""",involve,logo+cover,offer.logo=involve_cdn,upload,https://admin.gogocash.co/brands/o1,',
    );
  });
});
