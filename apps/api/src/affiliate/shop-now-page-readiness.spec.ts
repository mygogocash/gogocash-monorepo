import { createHash } from 'node:crypto';

import mongoose from 'mongoose';

import { shopHomeLandingUrl } from 'src/affiliate/member-tag';
import { reviewedMerchantAuthorities } from 'src/affiliate/merchant-authorities';
import { checkShopNowUrl } from 'src/affiliate/shop-now-url';
import { involveGeneralDestinationHash } from 'src/involve/involve-general-destination';
import { involveMintQuotaWindowStart } from 'src/involve/involve-mint-quota.policy';
import { INVOLVE_MINT_QUOTA_MATCH } from 'src/involve/involve-mint-quota.service';
import { XTRA_CLICK_SOURCE } from 'src/involve/schemas/deeplink.schema';
import { optimiseGeneralDestinationHash } from 'src/optimise/optimise-general-destination';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';
import {
  assessShopNowPageReadiness,
  formatShopNowPageReadiness,
  loadShopNowPageReadiness,
  redactReadinessText,
  refuseShopNowReadinessWrites,
  runShopNowPageReadinessCli,
  SHOP_NOW_READINESS_CONNECTION,
  ShopNowReadinessWriteRefusedError,
  shopNowPageReadinessJson,
  type ShopNowHolderRow,
  type ShopNowProgrammeRow,
} from '../../scripts/check-shop-now-page-readiness';

/*
 * #3054 step 1: the read-only check that must pass before
 * SHOP_NOW_PAGE_MINT_ENABLED is switched on.
 */

const LAZADA = {
  source: 'involve' as const,
  offerId: 4648,
  merchantId: 101504,
  trackingLink: 'https://invl.us/c/4648',
  merchantDomains: ['lazada.co.th'],
};
const PAGE =
  'https://www.lazada.co.th/products/sample-item-i123456789.html?spm=a2o4m.home';
const SHARE = 'https://s.lazada.co.th/s.abcde';
const MEMBER_A = '507f1f77bcf86cd799439011';
const MEMBER_B = '507f191e810c19729de860ea';
const NOW = new Date('2026-11-01T00:00:00.000Z');
const ENV = { INVOLVE_MINT_QUOTA_CAP: '1000' };

function programme(
  overrides: Partial<ShopNowProgrammeRow> = {},
): ShopNowProgrammeRow {
  return {
    name: 'Lazada',
    shopNowUrl: PAGE,
    ...LAZADA,
    ...overrides,
  };
}

function holder(overrides: Partial<ShopNowHolderRow> = {}): ShopNowHolderRow {
  return {
    userId: MEMBER_A,
    offerId: LAZADA.offerId,
    merchantId: LAZADA.merchantId,
    source: 'involve',
    destinationUrl: null,
    destinationHash: involveGeneralDestinationHash(),
    hashMissing: false,
    ...overrides,
  };
}

function assess(
  programmes: ShopNowProgrammeRow[],
  holders: ShopNowHolderRow[] = [],
  quotaUsed = 0,
  env: NodeJS.ProcessEnv = ENV,
) {
  return assessShopNowPageReadiness({
    programmes,
    holders,
    quotaUsed,
    now: NOW,
    env,
  });
}

describe('assessShopNowPageReadiness (#3054)', () => {
  it('passes a page with the same reason the save and the mint use', () => {
    const row = programme();
    const checked = checkShopNowUrl(row.shopNowUrl, {
      source: row.source,
      offer_id: row.offerId,
      merchant_id: row.merchantId,
      tracking_link: row.trackingLink,
      merchant_domains: row.merchantDomains,
    });
    const report = assess([row]);
    expect(checked.ok).toBe(true);
    expect(report.programmes).toEqual([
      { name: 'Lazada', source: 'involve', status: 'PASS' },
    ]);
    expect(report.ready).toBe(true);
  });

  it('fails a page with the check’s own reason and does not call it ready', () => {
    const row = programme({ shopNowUrl: SHARE });
    const checked = checkShopNowUrl(SHARE, {
      source: row.source,
      offer_id: row.offerId,
      merchant_id: row.merchantId,
      tracking_link: row.trackingLink,
      merchant_domains: row.merchantDomains,
    });
    const report = assess([row]);
    expect(checked.ok).toBe(false);
    expect(report.programmes[0]).toMatchObject({
      status: 'FAIL',
      reason: checked.reason,
    });
    expect(report.ready).toBe(false);
    expect(report.reasons.join('\n')).toContain(checked.reason);
  });

  it('counts a saved default link and an old no-destination link separately, and spends quota once per member', () => {
    const report = assess(
      [programme()],
      [
        holder(),
        holder({
          userId: MEMBER_B,
          destinationHash: null,
          destinationUrl: '',
          hashMissing: true,
        }),
        holder({
          userId: MEMBER_A,
          destinationHash: null,
          destinationUrl: null,
          hashMissing: true,
        }),
      ],
      10,
    );
    expect(report.savedDefaultMembers).toBe(1);
    expect(report.legacyNoDestinationMembers).toBe(2);
    // A already holds the default, and also an old link: one new page mint.
    expect(report.pageMintsToCover).toBe(2);
    expect(report.quota).toMatchObject({
      capped: true,
      left: 990,
      covers: true,
    });
    expect(report.ready).toBe(true);
  });

  it('does not spend quota for a member who already holds the page', () => {
    const report = assess(
      [programme()],
      [
        holder(),
        holder({
          destinationHash: createHash('sha256')
            .update(PAGE, 'utf8')
            .digest('hex'),
          destinationUrl: PAGE,
        }),
      ],
    );
    expect(report.savedDefaultMembers).toBe(1);
    expect(report.pageMintsToCover).toBe(0);
    expect(report.ready).toBe(true);
  });

  it('does not spend Involve quota for another network’s saved default link', () => {
    const { authorities } = reviewedMerchantAuthorities('accesstrade', {
      merchant_domains: ['lazada.co.th'],
      preview_url: undefined,
    });
    const home = shopHomeLandingUrl(authorities);
    expect(home).toBe('https://lazada.co.th/');
    const report = assess(
      [
        programme({
          name: 'Lazada AT',
          source: 'accesstrade',
          offerId: 520,
          merchantId: 9,
        }),
      ],
      [
        holder({
          offerId: 520,
          merchantId: 9,
          source: 'accesstrade',
          destinationUrl: home,
          destinationHash: createHash('sha256')
            .update(home ?? '', 'utf8')
            .digest('hex'),
        }),
      ],
    );
    expect(report.programmes[0]?.status).toBe('PASS');
    expect(report.savedDefaultMembers).toBe(1);
    expect(report.legacyNoDestinationMembers).toBe(0);
    expect(report.pageMintsToCover).toBe(0);
    expect(report.ready).toBe(true);
  });

  it('counts an Optimise saved default by the mint’s empty-destination hash', () => {
    const report = assess(
      [
        programme({
          name: 'Optimise shop',
          source: 'optimise',
          offerId: 77,
          merchantId: 8,
          trackingLink: 'https://clk.omgt1.com/abc',
        }),
      ],
      [
        holder({
          offerId: 77,
          merchantId: 8,
          source: 'optimise',
          destinationUrl: null,
          destinationHash: optimiseGeneralDestinationHash(),
        }),
      ],
    );
    expect(report.savedDefaultMembers).toBe(1);
    expect(report.pageMintsToCover).toBe(0);
  });

  it('ignores an Xtra click and a product link', () => {
    const report = assess(
      [programme()],
      [
        holder({ source: XTRA_CLICK_SOURCE }),
        holder({
          userId: MEMBER_B,
          destinationUrl: 'https://www.lazada.co.th/products/other-i1.html',
          destinationHash: 'f'.repeat(64),
        }),
      ],
    );
    expect(report.savedDefaultMembers).toBe(0);
    expect(report.legacyNoDestinationMembers).toBe(0);
    expect(report.pageMintsToCover).toBe(0);
  });

  it('does not ask the quota to cover members of a page that fails', () => {
    const report = assess([programme({ shopNowUrl: SHARE })], [holder()], 999, {
      INVOLVE_MINT_QUOTA_CAP: '1000',
    });
    expect(report.savedDefaultMembers).toBe(1);
    expect(report.pageMintsToCover).toBe(0);
    expect(report.ready).toBe(false);
    expect(report.reasons.some((reason) => reason.startsWith('Lazada'))).toBe(
      true,
    );
    expect(report.reasons.join('\n')).not.toContain('does not cover');
  });

  it('is NOT READY when the quota does not cover the members who would mint', () => {
    const report = assess(
      [programme()],
      [
        holder(),
        holder({
          userId: MEMBER_B,
          destinationHash: involveGeneralDestinationHash(),
        }),
      ],
      9,
      {
        INVOLVE_MINT_QUOTA_CAP: '10',
      },
    );
    expect(report.pageMintsToCover).toBe(2);
    expect(report.quota.left).toBe(1);
    expect(report.ready).toBe(false);
    expect(report.reasons).toContain(
      'Involve quota left 1 does not cover 2 members who would mint a new page.',
    );
  });

  it('treats an uncapped quota as covering every member', () => {
    const report = assess([programme()], [holder()], 5000, {
      INVOLVE_MINT_QUOTA_CAP: '0',
    });
    expect(report.quota.capped).toBe(false);
    expect(report.quota.left).toBeNull();
    expect(report.ready).toBe(true);
  });

  it('is NOT READY when no programme has a saved page', () => {
    const report = assess([]);
    expect(report.ready).toBe(false);
    expect(report.reasons).toContain('No programme has a saved Shop Now page.');
  });
});

describe('formatShopNowPageReadiness (#3054)', () => {
  it('prints READY with counts and names, and no ids, links or secrets', () => {
    const text = formatShopNowPageReadiness(
      assess(
        [programme()],
        [
          holder(),
          holder({
            userId: MEMBER_B,
            hashMissing: true,
            destinationHash: null,
          }),
        ],
      ),
    );
    expect(text).toContain('Lazada (involve): PASS');
    expect(text).toContain('Members holding a saved default link: 1');
    expect(text).toContain(
      'Members holding an old link with no destination: 1',
    );
    expect(text).toContain('Involve quota left: 1000 of 1000 over 30 days');
    expect(text.trim().endsWith('READY')).toBe(true);
    expect(text).not.toContain(PAGE);
    expect(text).not.toContain(LAZADA.trackingLink);
    expect(text).not.toContain(MEMBER_A);
    expect(text).not.toContain(MEMBER_B);
    expect(text).not.toContain(String(LAZADA.offerId));
    expect(text).not.toContain(String(LAZADA.merchantId));
    expect(text).not.toContain('[redacted]');
    expect(text).not.toContain('https://');
  });

  it('prints NOT READY and the failing reason, still without the link', () => {
    const text = formatShopNowPageReadiness(
      assess([programme({ shopNowUrl: SHARE })]),
    );
    expect(text).toContain('NOT READY');
    expect(text).toContain('FAIL —');
    expect(text).not.toContain(SHARE);
    expect(text).not.toContain('https://');
  });

  it('json keeps the verdict and drops links', () => {
    const json = shopNowPageReadinessJson(
      assess([programme({ shopNowUrl: SHARE })]),
    );
    expect(JSON.stringify(json)).not.toContain('http');
    expect(json.ready).toBe(false);
    expect(json.programmes[0]?.status).toBe('FAIL');
  });
});

describe('redactReadinessText', () => {
  it('removes links, object ids and hashes', () => {
    expect(
      redactReadinessText(
        `see ${PAGE} and ${MEMBER_A} and ${'ab'.repeat(32)} and mongodb://user:secret@host/db`,
      ),
    ).toBe('see [redacted] and [redacted] and [redacted] and [redacted]');
  });
});

describe('loadShopNowPageReadiness (#3054)', () => {
  function memoryDb(offers: Record<string, unknown>[]) {
    const finds: { name: string; filter: unknown; projection: unknown }[] = [];
    const counts: { name: string; filter: unknown }[] = [];
    const db: ReadOnlyAuditDb = {
      collection(name) {
        return {
          find: (filter, projection) => {
            finds.push({ name, filter, projection });
            const docs =
              name === 'offers'
                ? offers
                : [
                    {
                      user_id: { toHexString: () => MEMBER_A },
                      offer_id: LAZADA.offerId,
                      merchant_id: LAZADA.merchantId,
                      source: 'involve',
                      destination_hash: involveGeneralDestinationHash(),
                      destination_url: '',
                      deeplink: 'https://invl.me/secret-link',
                    },
                  ];
            return Object.assign((async function* () {})(), {
              toArray: async () => docs,
            });
          },
          countDocuments: async (filter) => {
            counts.push({ name, filter });
            return 4;
          },
        };
      },
    };
    return { db, finds, counts };
  }

  it('reads saved pages and quota with the service’s own match, and never selects the link', async () => {
    const { db, finds, counts } = memoryDb([
      {
        source: 'involve',
        offer_id: LAZADA.offerId,
        merchant_id: LAZADA.merchantId,
        offer_name: 'Lazada',
        offer_name_display: 'https://should-not-be-a-name.example/secret',
        tracking_link: LAZADA.trackingLink,
        merchant_domains: LAZADA.merchantDomains,
        shop_now_url: `  ${PAGE}  `,
      },
      { shop_now_url: '   ', offer_name: 'blank' },
    ]);
    const report = await loadShopNowPageReadiness(db, NOW, ENV);
    expect(finds[0]).toMatchObject({
      name: 'offers',
      filter: { shop_now_url: { $type: 'string' } },
    });
    expect(finds[0]?.projection).toMatchObject({ _id: 0, shop_now_url: 1 });
    expect(finds[1]).toMatchObject({
      name: 'deeplinks',
      projection: { _id: 0, destination_hash: 1, user_id: 1 },
    });
    expect(JSON.stringify(finds[1]?.projection)).not.toContain('deeplink');
    expect(counts).toEqual([
      {
        name: 'deeplinks',
        filter: {
          ...INVOLVE_MINT_QUOTA_MATCH,
          createdAt: {
            $gte: involveMintQuotaWindowStart(
              {
                cap: 1000,
                windowDays: 30,
                warnPct: 70,
                highWaterPct: 85,
                floorPct: { regular: 55, new: 25, top: 20 },
              },
              NOW,
            ),
          },
        },
      },
    ]);
    expect(report.programmes).toEqual([
      { name: 'unnamed programme', source: 'involve', status: 'PASS' },
    ]);
    expect(report.savedDefaultMembers).toBe(1);
    expect(report.quota.used).toBe(4);
    expect(formatShopNowPageReadiness(report)).not.toContain('secret');
  });

  it('does not read deeplinks when nothing has a saved page', async () => {
    const { db, finds } = memoryDb([]);
    const report = await loadShopNowPageReadiness(db, NOW, ENV);
    expect(finds.map((find) => find.name)).toEqual(['offers']);
    expect(report.ready).toBe(false);
  });
});

describe('refuseShopNowReadinessWrites (#3054)', () => {
  it('a write attempt fails, and a read aggregate without $out does not', () => {
    const restore = refuseShopNowReadinessWrites();
    const insert = mongoose.mongo.Collection.prototype.insertOne;
    const update = mongoose.mongo.Collection.prototype.updateOne;
    const remove = mongoose.mongo.Collection.prototype.deleteMany;
    const aggregate = mongoose.mongo.Collection.prototype.aggregate;
    try {
      expect(() => insert.call({})).toThrow(ShopNowReadinessWriteRefusedError);
      expect(() => update.call({})).toThrow(ShopNowReadinessWriteRefusedError);
      expect(() => remove.call({})).toThrow(ShopNowReadinessWriteRefusedError);
      expect(() => aggregate.call({}, [{ $out: 'offers' }])).toThrow(
        /\$out or \$merge/,
      );
      expect(() =>
        aggregate.call({}, [{ $match: { source: 'involve' } }]),
      ).not.toThrow(ShopNowReadinessWriteRefusedError);
    } finally {
      restore();
    }
  });
});

describe('runShopNowPageReadinessCli (#3054)', () => {
  const uri = 'mongodb://127.0.0.1:27017/shop_now_readiness';
  let errors: jest.SpyInstance;
  let logs: jest.SpyInstance;
  let create: jest.SpyInstance;

  beforeEach(() => {
    errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    logs = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    create = jest.spyOn(mongoose, 'createConnection');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(['--apply', '--write', '--fix'])(
    'given %s, refuses before connecting',
    async (flag) => {
      create.mockImplementation(() => {
        throw new Error('connected');
      });
      await expect(
        runShopNowPageReadinessCli([flag], { MONGO_URI: uri }),
      ).resolves.toBe(2);
      expect(create).not.toHaveBeenCalled();
      expect(String(errors.mock.calls[0]?.[0])).toContain('read-only');
    },
  );

  it('given no MONGO_URI, refuses before connecting', async () => {
    await expect(runShopNowPageReadinessCli([], {})).resolves.toBe(2);
    expect(create).not.toHaveBeenCalled();
  });

  it('installs the write refusal before it connects, on a read-only connection', async () => {
    let refused = false;
    create.mockImplementation((_uri: string, options: unknown) => {
      expect(options).toMatchObject(SHOP_NOW_READINESS_CONNECTION);
      return {
        asPromise: async () => {
          try {
            mongoose.mongo.Collection.prototype.insertOne.call({});
          } catch (error) {
            refused = error instanceof ShopNowReadinessWriteRefusedError;
          }
          throw new Error('stop before a real connection');
        },
        close: async () => undefined,
      };
    });
    await expect(
      runShopNowPageReadinessCli([], { MONGO_URI: uri }),
    ).resolves.toBe(1);
    expect(refused).toBe(true);
    const lastError = errors.mock.calls[errors.mock.calls.length - 1];
    expect(String(lastError?.[0])).not.toContain(uri);
  });

  it('prints the usage, which says there is no apply mode, and never connects', async () => {
    await expect(runShopNowPageReadinessCli(['--help'], {})).resolves.toBe(0);
    expect(String(logs.mock.calls[0]?.[0])).toContain('no apply mode');
    expect(create).not.toHaveBeenCalled();
  });
});
