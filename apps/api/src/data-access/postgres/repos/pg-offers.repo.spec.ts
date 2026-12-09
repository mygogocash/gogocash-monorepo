import type { PgQueryExecutor, PgSqlFragment } from '../pg-sql';
import {
  PgOffersRepo,
  type NewPgOfferRow,
  type PgOfferPatch,
  type PgOfferRow,
} from './pg-offers.repo';

interface RecordedCall {
  kind: 'query' | 'queryOne' | 'execute';
  text: string;
  values: unknown[];
}

function makeFakeDb(responder?: (call: RecordedCall) => unknown) {
  const calls: RecordedCall[] = [];
  const db: PgQueryExecutor = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T[]> {
      const { text, values } = stmt.compile();
      const call: RecordedCall = { kind: 'query', text, values };
      calls.push(call);
      return ((responder?.(call) as T[] | undefined) ?? []) as T[];
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T | null> {
      const { text, values } = stmt.compile();
      const call: RecordedCall = { kind: 'queryOne', text, values };
      calls.push(call);
      return ((responder?.(call) as T | null | undefined) ?? null) as T | null;
    },
    async execute(stmt: PgSqlFragment): Promise<number> {
      const { text, values } = stmt.compile();
      const call: RecordedCall = { kind: 'execute', text, values };
      calls.push(call);
      return ((responder?.(call) as number | undefined) ?? 1) as number;
    },
  };
  return { db, calls };
}

describe('PgOffersRepo', () => {
  const OID_OFFER = '65a000000000000000000001';
  const OID_BRAND = '65b000000000000000000002';

  it('quotes "type" and handles null-safe IS NOT DISTINCT FROM lookups', async () => {
    const sample = { id: OID_OFFER, offer_id: '101' } as PgOfferRow;
    const { db, calls } = makeFakeDb((c) =>
      c.kind === 'query' ? [sample] : sample,
    );
    const repo = new PgOffersRepo(db, 's_offers');

    expect(await repo.findById(OID_OFFER)).toEqual(sample);
    expect(await repo.findByIds([])).toEqual([]);
    expect(await repo.findByIds([OID_OFFER])).toEqual([sample]);
    expect(await repo.findBySourceAndOfferId(null, 101n)).toEqual(sample);
    expect(await repo.findByOfferIds([])).toEqual([]);
    expect(await repo.findByOfferIds([101n, 102])).toEqual([sample]);
    expect(await repo.findByBrandId(OID_BRAND)).toEqual([sample]);
    expect(await repo.findBySourceAndExternalId('impact', 'ext-1')).toEqual(
      sample,
    );

    expect(calls[0].text).toContain('"type"');
    expect(calls[0].text).toContain('FROM "s_offers"."offers" WHERE id = $1');
    expect(calls[2].text).toContain('source IS NOT DISTINCT FROM $1::text');
    expect(calls[2].values).toEqual([null, '101']);
    expect(calls[3].values).toEqual([['101', 102]]);
    expect(calls[4].text).toContain('WHERE brand_id = $1');
    expect(calls[5].text).toContain('AND provider_external_id = $2');
  });

  it('serializes jsonb, text[], exact_decimal, and quoted "type" on insert/patch/delete', async () => {
    const row: NewPgOfferRow = {
      id: OID_OFFER,
      offer_id: 5001,
      merchant_domains: ['shop.example.com'],
      commissions: [{ name: 'CPS', rate: '5.5' }],
      commission_store: '5.50',
      max_cap: '1000',
      type: 'cpa',
      source: 'involve',
    };
    const { db, calls } = makeFakeDb();
    const repo = new PgOffersRepo(db);

    expect(await repo.insert(row, null)).toBe('inserted');
    expect(calls[0].text).toContain('INSERT INTO "offers"');
    expect(calls[0].text).toContain('"type"');
    expect(calls[0].values).toEqual([
      OID_OFFER,
      5001,
      ['shop.example.com'],
      '[{"name":"CPS","rate":"5.5"}]',
      '5.50',
      '1000',
      'cpa',
      'involve',
    ]);

    const patch: PgOfferPatch = {
      disabled: true,
      max_cap: '1500.25',
      type: 'cps',
    };
    expect(await repo.updateFields(OID_OFFER, patch, null)).toBe(true);
    expect(calls[1].text).toBe(
      'UPDATE "offers" SET "disabled" = $1, "max_cap" = $2::numeric, "type" = $3 WHERE id = $4',
    );
    expect(calls[1].values).toEqual([true, '1500.25', 'cps', OID_OFFER]);

    expect(await repo.deleteById(OID_OFFER, null)).toBe(true);
    expect(calls[2].text).toBe('DELETE FROM "offers" WHERE id = $1');
  });

  it('returns duplicate on 23505 outside a transaction', async () => {
    const { db } = makeFakeDb(() => {
      throw Object.assign(new Error('dup'), { code: '23505' });
    });
    const repo = new PgOffersRepo(db);
    expect(await repo.insert({ id: OID_OFFER }, null)).toBe('duplicate');
  });
});
