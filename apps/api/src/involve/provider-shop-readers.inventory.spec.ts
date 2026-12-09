import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/*
 * #2835: Shopee's shop on an order is bookkeeping. No status, hold, payout,
 * rate or withdrawal path may read it, so only these files may name the
 * fields. A new reader is added here on purpose, in review.
 */
const API_SRC = path.resolve(__dirname, '..');

const ALLOWED = [
  'admin/shop-links/shop-link-order-counts.ts',
  // #6402 Part 30: the shop-links port's contract, test code without the
  // `.spec.ts` suffix, stores conversions with these fields to pin the
  // Shops page count on every store. It reads no order for any path.
  'admin/shop-links/shop-links.port.contract.ts',
  // Wave 3D-1: Postgres ShopLinksPort adapter counts Shops page orders via
  // `provider_shop_id` / `provider_same_shop` (mirror of `shop-link-order-counts.ts`).
  'admin/shop-links/shop-links.postgres.adapter.ts',
  // #6408, #6529 (2A): the canonical `conversions` Postgres repository maps the
  // full `0006_core_conversions.sql` column set (schema mirror of
  // `conversion.schema.ts`), reading no shop field for any money/status path.
  'data-access/postgres/repos/pg-conversions.repo.ts',
  // #6398 Part 10a: the Shopee shop stamp's write moved here from the ingest
  // helper (`involve-shopee-shop.ts`). The adapter names the shop id only in
  // that write's guard (`provider_shop_id: null`), and reads no shop field
  // for any path.
  'involve/conversion-ingest.mongo.adapter.ts',
  // #6466 Part 9: the ingest port's contract, test code without the
  // `.spec.ts` suffix, stores conversions with these fields and checks that
  // the Shopee shop stamp writes them once. It reads no order for any path.
  'involve/conversion-ingest.port.contract.ts',
  'involve/involve-shopee-shop.ts',
  'involve/provider-shop-backfill.ts',
  // Wave 3D-2 (#6403 Part 9b): PostgresConversionLifecycleAdapter maps the full
  // `0006_core_conversions.sql` column set (schema mirror of
  // `conversion.schema.ts`), reading no shop field for any money/status path.
  'quest-task-engine/conversion-lifecycle.postgres.adapter.ts',
  'withdraw/schemas/conversion.schema.ts',
];

const FIELD = /\bprovider_(?:shop_id|shop_type|same_shop)\b/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    if (!full.endsWith('.ts') || full.endsWith('.spec.ts')) return [];
    return [full];
  });
}

describe('Shopee shop fields stay bookkeeping (#2835)', () => {
  it('are named only by the schema, the ingest helper, the backfill and the Shops page count', () => {
    const naming = sourceFiles(API_SRC)
      .filter((file) => FIELD.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(API_SRC, file).split(path.sep).join('/'))
      .sort();
    expect(naming).toEqual(ALLOWED);
  });
});
