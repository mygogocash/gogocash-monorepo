import {
  formatShopMediaAudit,
  LIVE_SHOP_FILTER,
  parseShopMediaAuditArgs,
  runShopMediaAudit,
  runShopMediaAuditCli,
  shopMediaTrustWarning,
  toShopMediaCsv,
} from '../../scripts/audit-shop-media';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';
import { ACTIVE_OFFER_FILTER } from './active-offer-filter';

/*
 * #2838: `npm run audit:shop-media` is a read-only dry run. It refuses write
 * flags and runs only with MONGO_URI, reads the exact shops the public API
 * serves, and prints catalogue data (offer ids, names, media kinds) only.
 */

const BRAND_ID = '0123456789abcdef01234567';

function fakeDb(
  rows: Record<string, Record<string, unknown>[]>,
  calls: { name: string; filter: unknown; projection: unknown }[],
): ReadOnlyAuditDb {
  return {
    collection: (name) => ({
      find: (filter, projection) => {
        calls.push({ name, filter, projection });
        const found = rows[name] ?? [];
        return Object.assign(
          (async function* () {
            yield* found;
          })(),
          { toArray: async () => found },
        );
      },
      countDocuments: async () => 0,
    }),
  };
}

describe('audit-shop-media arguments (#2838)', () => {
  it('defaults to the production admin origin and JSON output', () => {
    expect(parseShopMediaAuditArgs([])).toEqual({
      help: false,
      adminOrigin: 'https://admin.gogocash.co',
      format: 'json',
    });
  });

  it('accepts an admin origin, CSV output and --dry-run', () => {
    expect(
      parseShopMediaAuditArgs([
        '--dry-run',
        '--admin-origin=https://admin-staging.gogocash.co/',
        '--csv',
      ]),
    ).toEqual({
      help: false,
      adminOrigin: 'https://admin-staging.gogocash.co',
      format: 'csv',
    });
  });

  it('is read-only: refuses write flags and any unknown flag', () => {
    expect(() => parseShopMediaAuditArgs(['--apply'])).toThrow(/read-only/);
    expect(() => parseShopMediaAuditArgs(['--confirm-target'])).toThrow(
      /read-only/,
    );
    expect(() => parseShopMediaAuditArgs(['--write'])).toThrow(/read-only/);
    expect(() => parseShopMediaAuditArgs(['--bogus'])).toThrow(/Unknown/);
    expect(() =>
      parseShopMediaAuditArgs(['--admin-origin=http://admin.example']),
    ).toThrow(/https/);
    expect(() => parseShopMediaAuditArgs(['--csv', '--json'])).toThrow(
      /not both/,
    );
  });
});

describe('runShopMediaAuditCli (#2838)', () => {
  const savedUri = process.env.MONGO_URI;
  const savedExitCode = process.exitCode;
  let errors: string[];
  let errorSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    errors = [];
    errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation((message: unknown) => {
        errors.push(String(message));
      });
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    logSpy.mockRestore();
    process.exitCode = savedExitCode;
    if (savedUri === undefined) delete process.env.MONGO_URI;
    else process.env.MONGO_URI = savedUri;
  });

  it('refuses to run without MONGO_URI', async () => {
    delete process.env.MONGO_URI;
    await runShopMediaAuditCli(['--csv']);
    expect(process.exitCode).toBe(2);
    expect(errors.join('\n')).toMatch(/MONGO_URI is required/);
  });

  it('refuses a write flag before connecting, without echoing the URI', async () => {
    process.env.MONGO_URI = 'mongodb://audit-user:s3cret-pass@db.invalid/app';
    await runShopMediaAuditCli(['--apply']);
    expect(process.exitCode).toBe(2);
    const output = errors.join('\n');
    expect(output).toMatch(/read-only/);
    expect(output).not.toContain('s3cret-pass');
    expect(output).not.toContain('db.invalid');
  });
});

describe('runShopMediaAudit (#2838)', () => {
  it('audits exactly the shops the public API serves', () => {
    expect(LIVE_SHOP_FILTER).toBe(ACTIVE_OFFER_FILTER);
  });

  it('only reads live offers and their enabled Brands, and reports the gaps', async () => {
    const calls: { name: string; filter: unknown; projection: unknown }[] = [];
    const db = fakeDb(
      {
        offers: [
          {
            _id: 'o-fine',
            offer_id: 1,
            offer_name: 'Fine',
            brand_id: BRAND_ID,
          },
          {
            _id: 'o-gap',
            offer_id: 4942,
            source: 'involve',
            offer_name: 'Gother (TH) - CPS',
            logo: 'https://img.involve.asia/g.png',
          },
        ],
        brands: [
          {
            _id: BRAND_ID,
            brand_name: 'Fine',
            logo: 'https://media.gogocash.co/brands/fine.webp',
            banner: 'https://media.gogocash.co/brands/fine-cover.webp',
          },
        ],
      },
      calls,
    );

    const result = await runShopMediaAudit(db, {
      adminOrigin: 'https://admin.gogocash.co',
    });

    expect(calls.map((call) => call.name)).toEqual(['offers', 'brands']);
    expect(calls[0].filter).toBe(LIVE_SHOP_FILTER);
    const brandFilter = calls[1].filter as {
      _id: { $in: unknown[] };
      disabled: unknown;
    };
    expect(brandFilter.disabled).toEqual({ $ne: true });
    expect(brandFilter._id.$in.map(String)).toEqual([BRAND_ID]);
    for (const call of calls) {
      expect(Object.values(call.projection as object)).not.toContain(0);
    }
    expect(result.shops).toEqual([
      expect.objectContaining({
        offer_id: 4942,
        name: 'Gother',
        missing: ['logo', 'cover'],
        next_step: 'upload',
      }),
    ]);
    expect(result.summary).toEqual(
      expect.objectContaining({
        live_shops_checked: 2,
        shops_with_gaps: 1,
        no_logo_and_no_cover: 1,
      }),
    );
  });

  it('skips the Brand read when no live shop links a Brand', async () => {
    const calls: { name: string; filter: unknown; projection: unknown }[] = [];
    const db = fakeDb({ offers: [{ _id: 'o1', offer_name: 'Solo' }] }, calls);
    await runShopMediaAudit(db, { adminOrigin: 'https://admin.gogocash.co' });
    expect(calls.map((call) => call.name)).toEqual(['offers']);
  });
});

describe('audit-shop-media output (#2838)', () => {
  const row = {
    offer_object_id: 'o1',
    offer_id: 4023,
    source: 'involve',
    name: 'Charles & Keith',
    partner_name: 'Charles & Keith (MY) CPS',
    countries: 'Malaysia, "Singapore"',
    missing: ['logo', 'cover'] as Array<'logo' | 'cover'>,
    brand_id: null,
    raw_kinds: {
      'offer.logo': 'involve_cdn' as const,
      'offer.banner': 'empty' as const,
    },
    admin_offer_url: 'https://admin.gogocash.co/brands/o1',
    next_step: 'upload' as const,
  };

  it('writes CSV with quoted cells', () => {
    const csv = toShopMediaCsv([row]);
    const [header, line] = csv.trim().split('\n');
    expect(header).toBe(
      'offer_id,name,partner_name,countries,source,missing,stored_refs,next_step,admin_offer_url,brand_id',
    );
    expect(line).toBe(
      '4023,"Charles & Keith","Charles & Keith (MY) CPS","Malaysia, ""Singapore""",involve,logo+cover,offer.logo=involve_cdn,upload,https://admin.gogocash.co/brands/o1,',
    );
  });

  it('keeps a partner-supplied name from opening as a spreadsheet formula', () => {
    const csv = toShopMediaCsv([
      { ...row, name: '=HYPERLINK("x")', partner_name: '+1' },
    ]);
    const line = csv.trim().split('\n')[1];
    expect(line.startsWith(`4023,"'=HYPERLINK(""x"")",'+1,`)).toBe(true);
  });

  it('prints JSON with the summary and the trust check, or bare CSV', () => {
    const result = {
      summary: {
        live_shops_checked: 1,
        shops_with_gaps: 1,
        no_logo_and_no_cover: 1,
        no_logo_only: 0,
        no_cover_only: 0,
        by_next_step: { upload: 1 },
        media_trust: {
          production_media_origin_trusted: true,
          staging_bucket_trusted: false,
        },
      },
      shops: [row],
    };
    expect(JSON.parse(formatShopMediaAudit(result, 'json'))).toEqual({
      audit: 'shop-media',
      issue: 2838,
      ...result,
    });
    const csv = formatShopMediaAudit(result, 'csv');
    expect(csv.startsWith('offer_id,')).toBe(true);
    expect(csv.endsWith('\n')).toBe(false);
  });

  it('warns when this environment would not judge media like production', () => {
    expect(
      shopMediaTrustWarning({
        production_media_origin_trusted: true,
        staging_bucket_trusted: false,
      }),
    ).toBeNull();
    expect(
      shopMediaTrustWarning({
        production_media_origin_trusted: false,
        staging_bucket_trusted: true,
      }),
    ).toMatch(/R2_PUBLIC_BASE_URL=https:\/\/media\.gogocash\.co/);
  });
});
