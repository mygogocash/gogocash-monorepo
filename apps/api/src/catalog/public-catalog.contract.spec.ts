import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  PUBLIC_CATALOG_BANNER_FIELDS,
  PUBLIC_CATALOG_PRODUCT_FIELDS,
} from './public-catalog';

/*
 * The public catalogue banner and product allowlists are a cross-app
 * contract. The customer app and web read `GET /catalog/home` and
 * `GET /catalog/products/:slug` as `CustomerCatalogBanner` and
 * `CustomerCatalogProduct`, and render them in `CustomerCatalogScreens`. A
 * field the app reads but an allowlist drops would not fail loudly: the type
 * still compiles and the tile renders blank. Asserted against source on both
 * sides for that reason.
 */

// apps/api/src/catalog -> repo root
const repoRoot = resolve(__dirname, '../../../..');

const catalogTypesSource = readFileSync(
  resolve(repoRoot, 'apps/app/src/catalog/types.ts'),
  'utf8',
);
const catalogScreenSource = readFileSync(
  resolve(repoRoot, 'apps/app/src/screens/CustomerCatalogScreens.tsx'),
  'utf8',
);

/** Field names declared on `export type <name> = { ... }`. */
function declaredFields(typeName: string): string[] {
  const start = catalogTypesSource.indexOf(`export type ${typeName} = {`);
  expect(start).toBeGreaterThan(-1);
  const body = catalogTypesSource.slice(
    start,
    catalogTypesSource.indexOf('};', start),
  );
  return [...body.matchAll(/^\s+([a-z_]+)\??:/gm)].map((match) => match[1]);
}

/** Every distinct field the catalog screen reads through `pattern`. */
function fieldsReadByScreen(pattern: RegExp): string[] {
  return [
    ...new Set(
      [...catalogScreenSource.matchAll(pattern)].map((match) => match[1]),
    ),
  ];
}

const AUDIT_FIELDS = [
  'created_by',
  'updated_by',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
  '__v',
];

describe('public catalogue banner > customer app contract', () => {
  const allowed: readonly string[] = PUBLIC_CATALOG_BANNER_FIELDS;

  it('keeps every field the app type CustomerCatalogBanner declares', () => {
    const fields = declaredFields('CustomerCatalogBanner');

    expect(fields).toEqual(
      expect.arrayContaining(['_id', 'title', 'image_url', 'cta_type']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('keeps every banner field the catalog screen renders', () => {
    const fields = fieldsReadByScreen(/\bbanners\[0\]\.([a-z_]+)/g);

    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('never lists an audit or scheduling field', () => {
    for (const field of [
      ...AUDIT_FIELDS,
      'priority',
      'locale',
      'device',
      'status',
      'starts_at',
      'ends_at',
    ]) {
      expect(allowed).not.toContain(field);
    }
  });
});

describe('public catalogue product > customer app contract', () => {
  const allowed: readonly string[] = PUBLIC_CATALOG_PRODUCT_FIELDS;

  it('keeps every field the app type CustomerCatalogProduct declares', () => {
    const fields = declaredFields('CustomerCatalogProduct');

    expect(fields).toEqual(
      expect.arrayContaining(['_id', 'title', 'slug', 'default_sku']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('keeps every product field the catalog screens render', () => {
    const fields = fieldsReadByScreen(/\bproduct\.([a-z_]+)/g);

    expect(fields).toEqual(
      expect.arrayContaining(['_id', 'default_sku', 'price_amount']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('never lists an audit, scheduling or internal merchandising field', () => {
    for (const field of [
      ...AUDIT_FIELDS,
      'offer_id',
      'variants',
      'tags',
      'published_at',
      'scheduled_start_at',
      'scheduled_end_at',
      'seo_title',
      'seo_description',
    ]) {
      expect(allowed).not.toContain(field);
    }
  });
});
