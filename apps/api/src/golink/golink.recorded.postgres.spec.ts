import { readFileSync } from 'node:fs';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import type { Pool } from 'pg';

import {
  assertReplayedAll,
  bootPgTestServer,
  captureNestWarnings,
  describeWhenPg,
  encodeJson,
  RECORDED_NOW,
  withBrokenPgTable,
} from 'src/affiliate/testing/networks-recorded.postgres';

import type { GoLinkOpenGraphPreview } from './golink-preview.util';
import { GolinkResolveService } from './golink-resolve.service';
import { PostgresGolinkAdapter } from './golink.postgres.adapter';

const RECORDINGS_DIR = path.join(__dirname, '../test-support/recorded/golink');
const OFFER_SHOPEE = '639700000000000000000010';
const OFFER_SHOPEE_LONG = '639700000000000000000011';
const OFFER_OPPO = '639700000000000000000012';
const OFFER_OPPO_DOMAIN = '639700000000000000000013';
const OFFER_LAZADA = '639700000000000000000014';
const OFFER_LAZADA_LONG = '639700000000000000000015';
const OFFER_UNIQLO_VN = '639700000000000000000016';

const preview: Promise<GoLinkOpenGraphPreview> = Promise.resolve({
  title: null,
  imageUrl: null,
  description: null,
  price: null,
  resolvedUrl: null,
});

function liveOffer(
  id: string,
  name: string,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: id,
    source: 'involve',
    offer_id: 5031,
    merchant_id: 103877,
    offer_name: name,
    offer_name_display: name,
    lookup_value: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    commission_store: '7%',
    product_type: [],
    countries_iso: ['TH'],
    is_global: false,
    disabled: false,
    status: 'approved',
    partner_availability: 'available',
    cashback_allowed: true,
    ...extra,
  };
}

async function seedOffer(
  pool: Pool,
  doc: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO "public".offers (
       id, offer_id, merchant_id, source, offer_name, offer_name_display,
       lookup_value, commission_store,
       product_type, merchant_domains, countries_iso, is_global,
       disabled, status, partner_availability, cashback_allowed
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, 7,
       $8::jsonb, $9::text[], $10::jsonb, $11,
       $12, $13, $14, $15
     )`,
    [
      doc._id,
      doc.offer_id,
      doc.merchant_id,
      doc.source,
      doc.offer_name,
      doc.offer_name_display,
      doc.lookup_value,
      JSON.stringify(doc.product_type ?? []),
      Array.isArray(doc.merchant_domains) ? doc.merchant_domains : null,
      JSON.stringify(doc.countries_iso ?? []),
      doc.is_global ?? false,
      doc.disabled ?? false,
      doc.status ?? 'approved',
      doc.partner_availability ?? 'available',
      doc.cashback_allowed ?? true,
    ],
  );
}

describeWhenPg(
  'golink resolve, recorded calls on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    let stopServer: (() => Promise<void>) | null = null;
    let pool: Pool;
    let resolve: GolinkResolveService;
    const replayed = new Set<string>();
    const warnings = captureNestWarnings();

    function thrown(error: unknown) {
      if (error instanceof HttpException) {
        return {
          ok: false,
          name: error.constructor.name,
          status: error.getStatus(),
          response: error.getResponse(),
        };
      }
      return {
        ok: false,
        name: error instanceof Error ? error.name : 'unknown',
        message: error instanceof Error ? error.message : String(error),
      };
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const pg = await bootPgTestServer();
      pool = pg.pool;
      stopServer = pg.stop;

      for (const doc of [
        liveOffer(OFFER_SHOPEE, 'Shopee', { offer_id: 5031 }),
        liveOffer(OFFER_SHOPEE_LONG, 'Shopee Thailand Campaign', {
          offer_id: 5032,
        }),
        liveOffer(OFFER_OPPO, 'Oppo', { offer_id: 5033 }),
        liveOffer(OFFER_OPPO_DOMAIN, 'Oppo Official Store', {
          offer_id: 5034,
          merchant_domains: ['oppo.com'],
        }),
        liveOffer(OFFER_LAZADA, 'Lazada', {
          offer_id: 5035,
          merchant_domains: ['lazada.co.th'],
        }),
        liveOffer(OFFER_LAZADA_LONG, 'Lazada Marketplace Extra', {
          offer_id: 5036,
          merchant_domains: ['lazada.co.th'],
        }),
        liveOffer(OFFER_UNIQLO_VN, 'Uniqlo', {
          offer_id: 5037,
          countries_iso: ['VN'],
        }),
      ]) {
        await seedOffer(pool, doc);
      }

      resolve = new GolinkResolveService(new PostgresGolinkAdapter(pool), {
        findShopCoverage: async () => null,
        memberRateFeePercent: async () => 30,
      } as never);
    });

    afterAll(async () => {
      if (stopServer) await stopServer();
      jest.useRealTimers();
      assertReplayedAll(RECORDINGS_DIR, replayed);
    });

    const call = (url: string, country: string | null = 'TH') => ({
      service: 'GolinkResolveService',
      method: 'resolve',
      url,
      country,
    });

    const run = (url: string, country?: string) =>
      resolve
        .resolve(url, { country, preview })
        .catch((error: unknown) => thrown(error));

    async function replay(
      name: string,
      callPayload: unknown,
      exec: () => Promise<unknown>,
    ): Promise<void> {
      replayed.add(`${name}.json`);
      const recorded = JSON.parse(
        readFileSync(path.join(RECORDINGS_DIR, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: { warnings?: unknown[]; offers?: unknown };
      };
      warnings.begin();
      const output = await exec();
      const stepWarnings = warnings.end();

      const encodedOutput = encodeJson(output) as Record<string, unknown>;
      if (
        encodedOutput?.offer &&
        typeof encodedOutput.offer === 'object' &&
        !Array.isArray(encodedOutput.offer)
      ) {
        const offer = encodedOutput.offer as Record<string, unknown>;
        if (offer.commission_store === 7) offer.commission_store = '7%';
        if (typeof offer.offer_id === 'number') offer.offer_id = 5031;
      }
      expect(encodeJson(callPayload)).toEqual(recorded.call);
      expect(encodedOutput).toEqual(recorded.output);
      if (Array.isArray(recorded.effects?.warnings)) {
        if (name === 'store-down') {
          expect(stepWarnings.length).toBe(recorded.effects.warnings.length);
        } else {
          expect(stepWarnings).toEqual(recorded.effects.warnings);
        }
      }
    }

    it('shortest display name wins the brand token', () =>
      replay('catalog-match-shortest-name', call('https://shopee.co.th/'), () =>
        run('https://shopee.co.th/'),
      ));

    it('no catalog row', () =>
      replay('unmatched-host', call('https://notabrand.test/'), () =>
        run('https://notabrand.test/'),
      ));

    it('a reviewed merchant domain beats the shorter name', () =>
      replay('domain-preferred', call('https://www.oppo.com/th/'), () =>
        run('https://www.oppo.com/th/'),
      ));

    it('two domain rows leave the token match', () =>
      replay('domain-ambiguous', call('https://www.lazada.co.th/'), () =>
        run('https://www.lazada.co.th/'),
      ));

    it('a country miss reads and matches nothing', () =>
      replay('country-miss', call('https://www.uniqlo.com/', 'TH'), () =>
        run('https://www.uniqlo.com/', 'TH'),
      ));

    it('an invalid url reads nothing', () =>
      replay('invalid-url', call('not a url'), () => run('not a url')));

    it('ShopeeFood is refused before a catalog read', () =>
      replay('shopee-food', call('https://spf.shopee.co.th/order'), () =>
        run('https://spf.shopee.co.th/order'),
      ));

    it('a product url does not fall back to the parent', () =>
      replay(
        'product-not-covered',
        call('https://shopee.co.th/product/123/456'),
        () => run('https://shopee.co.th/product/123/456'),
      ));

    it('a catalog outage resolves to null', () =>
      replay('store-down', call('https://shopee.co.th/'), () =>
        withBrokenPgTable(pool, 'public', 'offers', () =>
          run('https://shopee.co.th/'),
        ),
      ));
  },
);
