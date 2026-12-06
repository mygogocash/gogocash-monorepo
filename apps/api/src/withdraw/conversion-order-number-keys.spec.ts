import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  ORDER_NUMBER_KEYS_BACKFILL_FILTER,
  orderNumberKeysAfterWrite,
  parseOrderNumberKeysBackfillOptions,
  runOrderNumberKeysBackfill,
  type OrderNumberKeysBackfillRow,
} from './conversion-order-number-keys';
import { MongoConversionOrderNumberKeysAdapter } from './conversion-order-number-keys.mongo.adapter';

const LAZADA = { offer_name: 'Lazada TH', merchant_id: 77, conversion_id: 1 };

function cursorModel(rows: OrderNumberKeysBackfillRow[]) {
  const find = jest.fn(() => ({
    lean: () => ({
      cursor: () =>
        (async function* () {
          for (const row of rows) yield row;
        })(),
    }),
  }));
  const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
  return { find, updateOne };
}

describe('orderNumberKeysAfterWrite (#3132)', () => {
  it('keeps the stored order fields under a write that does not carry them', () => {
    expect(
      orderNumberKeysAfterWrite(
        { ...LAZADA, adv_sub2: 'LZD-777' },
        { conversion_id: 1, conversion_status: 'approved' },
      ),
    ).toEqual(['LZD-777']);
  });

  it("lets the write's own order fields win, and skips the write's undefined values", () => {
    const stored = { ...LAZADA, adv_sub2: 'OLD-111' };
    expect(
      orderNumberKeysAfterWrite(stored, { adv_sub2: ' new-222 ' }),
    ).toEqual(['NEW-222']);
    expect(orderNumberKeysAfterWrite(stored, { adv_sub2: undefined })).toEqual([
      'OLD-111',
    ]);
  });

  it('reads a Shopee checkout and order pair, and names no key for a synthetic reward', () => {
    expect(
      orderNumberKeysAfterWrite(null, {
        offer_name: 'Shopee TH',
        conversion_id: 131,
        adv_sub1: 'CHK2410|2410ABCD99',
      }),
    ).toEqual(['2410ABCD99', 'CHK2410']);
    expect(
      orderNumberKeysAfterWrite(null, {
        ...LAZADA,
        adv_sub2: 'QUEST-123',
        quest_synthetic_reward: true,
      }),
    ).toEqual([]);
  });

  it('a write that carries an order field as null clears the stored key, as its $set does', () => {
    // The lifecycle $set and the direct write both store a null as null, so the
    // stored key is gone after the write, and the helper must drop it too.
    expect(
      orderNumberKeysAfterWrite(
        { ...LAZADA, adv_sub2: 'LZD-901' },
        { adv_sub2: null },
      ),
    ).toEqual([]);
  });
});

describe('backfill:conversion-order-number-keys (#3132)', () => {
  it('is a dry run unless --apply is passed, and --dry-run wins', () => {
    expect(parseOrderNumberKeysBackfillOptions([])).toEqual({ apply: false });
    expect(parseOrderNumberKeysBackfillOptions(['--apply'])).toEqual({
      apply: true,
    });
    expect(
      parseOrderNumberKeysBackfillOptions(['--apply', '--dry-run']),
    ).toEqual({
      apply: false,
    });
  });

  it('a dry run writes nothing and counts what it would key', async () => {
    const model = cursorModel([
      { _id: 'a', ...LAZADA, adv_sub2: 'LZD-555' },
      { _id: 'b', offer_name: 'Optimise shop', conversion_id: 2 },
    ]);
    const report = await runOrderNumberKeysBackfill(
      { port: new MongoConversionOrderNumberKeysAdapter(model) },
      { apply: false },
    );
    expect(report).toEqual({
      mode: 'dry_run',
      scanned: 2,
      keyed: 1,
      keyed_empty: 1,
      skipped_changed: 0,
      errors: 0,
    });
    expect(model.updateOne).not.toHaveBeenCalled();
    expect(model.find).toHaveBeenCalledWith(
      ORDER_NUMBER_KEYS_BACKFILL_FILTER,
      expect.objectContaining({
        _id: 1,
        conversion_id: 1,
        merchant_id: 1,
        offer_name: 1,
        adv_sub1: 1,
        adv_sub2: 1,
        adv_sub5: 1,
        quest_synthetic_reward: 1,
      }),
    );
    expect(ORDER_NUMBER_KEYS_BACKFILL_FILTER).toEqual({
      order_number_keys: { $exists: false },
    });
  });

  it('apply keys each row once, guarded on the field still being absent', async () => {
    const model = cursorModel([
      { _id: 'a', ...LAZADA, adv_sub2: 'LZD-555' },
      { _id: 'b', offer_name: 'Optimise shop', conversion_id: 2 },
    ]);
    const report = await runOrderNumberKeysBackfill(
      { port: new MongoConversionOrderNumberKeysAdapter(model) },
      { apply: true },
    );
    // timestamps: false keeps updatedAt on the row's last real change.
    expect(model.updateOne).toHaveBeenNthCalledWith(
      1,
      { _id: 'a', order_number_keys: { $exists: false } },
      { $set: { order_number_keys: ['LZD-555'] } },
      { timestamps: false },
    );
    expect(model.updateOne).toHaveBeenNthCalledWith(
      2,
      { _id: 'b', order_number_keys: { $exists: false } },
      { $set: { order_number_keys: [] } },
      { timestamps: false },
    );
    expect(report).toMatchObject({ mode: 'apply', keyed: 1, keyed_empty: 1 });
  });

  it('skips a row the ingest keyed between the read and the write', async () => {
    const model = cursorModel([{ _id: 'a', ...LAZADA, adv_sub2: 'LZD-555' }]);
    model.updateOne.mockResolvedValue({ modifiedCount: 0 });
    const report = await runOrderNumberKeysBackfill(
      { port: new MongoConversionOrderNumberKeysAdapter(model) },
      { apply: true },
    );
    expect(report).toMatchObject({ keyed: 0, skipped_changed: 1 });
  });

  it('counts a failed write and goes on', async () => {
    const model = cursorModel([
      { _id: 'a', ...LAZADA, adv_sub2: 'LZD-555' },
      { _id: 'b', ...LAZADA, adv_sub2: 'LZD-556' },
    ]);
    model.updateOne
      .mockRejectedValueOnce(new Error('write conflict'))
      .mockResolvedValueOnce({ modifiedCount: 1 });
    const report = await runOrderNumberKeysBackfill(
      { port: new MongoConversionOrderNumberKeysAdapter(model) },
      { apply: true },
    );
    expect(report).toMatchObject({ errors: 1, keyed: 1 });
  });

  it('is exposed as a dry-run-default CLI that needs --confirm-target to write', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command =
      packageJson.scripts['backfill:conversion-order-number-keys'];
    expect(command).toContain(
      'scripts/backfill-conversion-order-number-keys.ts',
    );
    expect(command).not.toContain('--apply');
    const script = resolve(
      __dirname,
      '../../scripts/backfill-conversion-order-number-keys.ts',
    );
    expect(existsSync(script)).toBe(true);
    const source = readFileSync(script, 'utf8');
    expect(source).toContain('parseOrderNumberKeysBackfillOptions');
    expect(source).toContain("argument('confirm-target')");
  });
});
