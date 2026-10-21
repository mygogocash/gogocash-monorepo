import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MEMBER_ORDER_FIELDS } from './member-order';

/*
 * The member order allowlist is a cross-app contract. The customer app reads
 * `GET /commerce/orders` as `CustomerOrder` and renders it on
 * `CustomerOrdersScreen`. A field the app reads but the allowlist drops would
 * not fail loudly: the type still compiles and the row renders blank.
 * Asserted against source on both sides for that reason.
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

/** Field names declared on `export type CustomerOrder = { ... }`. */
function customerOrderFields(): string[] {
  const start = catalogTypesSource.indexOf('export type CustomerOrder = {');
  expect(start).toBeGreaterThan(-1);
  const body = catalogTypesSource.slice(
    start,
    catalogTypesSource.indexOf('};', start),
  );
  return [...body.matchAll(/^\s+([a-z_]+)\??:/gm)].map((match) => match[1]);
}

/** Every `order.<field>` the orders screen reads. */
function orderFieldsReadByScreen(): string[] {
  const start = catalogScreenSource.indexOf(
    'export function CustomerOrdersScreen(',
  );
  expect(start).toBeGreaterThan(-1);
  const end = catalogScreenSource.indexOf('\nexport function ', start + 1);
  const body = catalogScreenSource.slice(start, end === -1 ? undefined : end);
  return [
    ...new Set(
      [...body.matchAll(/\border\.([a-z_]+)/g)].map((match) => match[1]),
    ),
  ];
}

describe('member order > customer app contract', () => {
  const allowed: readonly string[] = MEMBER_ORDER_FIELDS;

  it('keeps every field the app type CustomerOrder declares', () => {
    const fields = customerOrderFields();

    expect(fields).toEqual(
      expect.arrayContaining(['_id', 'order_number', 'status']),
    );
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('keeps every order field the orders screen renders', () => {
    const fields = orderFieldsReadByScreen();

    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      expect(allowed).toContain(field);
    }
  });

  it('never lists a staff-only or audit order field', () => {
    for (const field of [
      'admin_note',
      'user_id',
      'checkout_session_id',
      'payment_provider',
      'createdAt',
      'updatedAt',
      '__v',
    ]) {
      expect(allowed).not.toContain(field);
    }
  });
});
