import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PUBLIC_BRAND_FIELDS } from './public-brand';

/*
 * The public Brand allowlist is a cross-app contract. The customer app and
 * web read published shops from `GET /catalog/home` as `CustomerCatalogShop`
 * and render them in `CustomerCatalogHomeScreen`. A field the app reads but
 * the allowlist drops would not fail loudly: the type still compiles and the
 * tile renders with a blank logo or name. Asserted against source on both
 * sides for that reason.
 */

// apps/api/src/brand -> repo root
const repoRoot = resolve(__dirname, '../../../..');

const catalogTypesSource = readFileSync(
  resolve(repoRoot, 'apps/app/src/catalog/types.ts'),
  'utf8',
);
const catalogScreenSource = readFileSync(
  resolve(repoRoot, 'apps/app/src/screens/CustomerCatalogScreens.tsx'),
  'utf8',
);

/** Field names declared on `export type CustomerCatalogShop = { ... }`. */
function customerCatalogShopFields(): string[] {
  const start = catalogTypesSource.indexOf(
    'export type CustomerCatalogShop = {',
  );
  expect(start).toBeGreaterThan(-1);
  const body = catalogTypesSource.slice(
    start,
    catalogTypesSource.indexOf('};', start),
  );
  return [...body.matchAll(/^\s+([a-z_]+)\??:/gm)].map((match) => match[1]);
}

/** Every `shop.<field>` the catalog screen reads. */
function shopFieldsReadByScreen(): string[] {
  return [
    ...new Set(
      [...catalogScreenSource.matchAll(/\bshop\.([a-z_]+)/g)].map(
        (match) => match[1],
      ),
    ),
  ];
}

describe('public Brand > customer app contract', () => {
  const allowed: readonly string[] = PUBLIC_BRAND_FIELDS;

  it('keeps every field the app type CustomerCatalogShop declares', () => {
    const fields = customerCatalogShopFields();

    expect(fields).toEqual(
      expect.arrayContaining(['_id', 'brand_name', 'logo']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('keeps every shop field the catalog screen renders', () => {
    const fields = shopFieldsReadByScreen();

    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('never lists an admin-only Brand field', () => {
    for (const field of [
      'main_links',
      'updated_by',
      'createdAt',
      'updatedAt',
      '__v',
      'disabled',
      'route_mode',
    ]) {
      expect(allowed).not.toContain(field);
    }
  });
});
