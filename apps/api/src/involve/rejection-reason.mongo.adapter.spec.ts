import { readFileSync } from 'node:fs';
import path from 'node:path';

import { MongoRejectionReasonAdapter } from './rejection-reason.mongo.adapter';

/**
 * #6398 Part 3: commands the rejection-reason port sends, pinned without a
 * database. The recorded step 04-stamp-known-note.json holds the override read
 * the ingest-style path uses first.
 *
 * Mutant table (adapter-only; killed by this file unless noted):
 * | id | mutation | killer |
 * | RR1 | drop `_id: 0` on override projection | loadOverrideRows command test |
 * | RR2 | sort open list by `first_seen_at` not `last_seen_at` | contract listOpen |
 * | RR3 | omit `open: true` on upsert insert | contract queueUnmapped |
 * | RR4 | use `returnDocument: 'after'` on upsert | upsertMapping command test |
 * | RR5 | `$inc` on duplicate conversion id path | queueUnmapped second update test |
 * | RR6 | map `updateMany` without closing `open` | contract map path (fake/mongo) |
 * | RR7 | drop `$slice` on example ids | queueUnmapped push options test |
 * | RR8 | find mappings without `mapped_at` sort | listSavedMappings command test |
 * | RR9 | `upsert: false` on first queue write | queueUnmapped upsert option test |
 * | RR10 | load overrides with `.exec()` dropped | chain includes exec (result-equivalent with await; killed by command JSON shape) |
 */

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/involve-small-p3',
);

function leanExec<T>(value: T) {
  const chain = {
    lean: jest.fn(() => ({ exec: jest.fn(async () => value) })),
  };
  return chain;
}

describe('MongoRejectionReasonAdapter commands (#6398 Part 3)', () => {
  it('loadMappingOverrideRows asks for note_key and type only', async () => {
    const exec = jest.fn(async () => []);
    const find = jest.fn(() => ({ lean: () => ({ exec }) }));
    const adapter = new MongoRejectionReasonAdapter(
      { updateOne: jest.fn() } as never,
      { find } as never,
    );
    await adapter.loadMappingOverrideRows();
    expect(find).toHaveBeenCalledWith({}, { note_key: 1, type: 1, _id: 0 });
    expect(exec).toHaveBeenCalled();
  });

  it('queueUnmapped uses upsert then conditional increment with $slice', async () => {
    const updateOne = jest.fn().mockResolvedValue({ acknowledged: true });
    const adapter = new MongoRejectionReasonAdapter(
      { updateOne } as never,
      {} as never,
    );
    await adapter.queueUnmapped({
      noteKey: 'note',
      sampleNote: 'Note',
      source: 'involve',
      conversionId: 9,
      maxSampleLength: 200,
      exampleConversionLimit: 5,
    });
    expect(updateOne.mock.calls[0][2]).toEqual({ upsert: true });
    expect(updateOne).toHaveBeenCalledTimes(2);
    expect(updateOne.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        $push: {
          example_conversion_ids: { $each: [9], $slice: -5 },
        },
      }),
    );
  });

  it('listSavedMappings sorts newest mapped_at first', async () => {
    const sort = jest.fn(() => ({
      limit: jest.fn(() => leanExec([])),
    }));
    const find = jest.fn(() => ({ sort }));
    const adapter = new MongoRejectionReasonAdapter(
      {} as never,
      { find } as never,
    );
    await adapter.listSavedMappings(25);
    expect(sort).toHaveBeenCalledWith({ mapped_at: -1 });
  });

  it('upsertMapping uses returnDocument before', async () => {
    const findOneAndUpdate = jest.fn(() => leanExec(null));
    const adapter = new MongoRejectionReasonAdapter(
      { updateMany: jest.fn() } as never,
      { findOneAndUpdate } as never,
    );
    await adapter.upsertMapping({
      noteKey: 'note',
      type: 'other',
      actorId: 'admin',
      mappedAt: new Date(),
    });
    const options = (findOneAndUpdate as jest.Mock).mock.calls[0]?.[2] as
      Record<string, unknown> | undefined;
    expect(options).toEqual(
      expect.objectContaining({ returnDocument: 'before', upsert: true }),
    );
  });

  describe('command recording step 4 (04-stamp-known-note)', () => {
    it('the override read matches the recorded projection', () => {
      const recording = JSON.parse(
        readFileSync(path.join(RECORDINGS, '04-stamp-known-note.json'), 'utf8'),
      );
      const commands = recording.effects.commands as {
        collection: string;
        projection?: Record<string, unknown>;
      }[];
      const maps = commands.find(
        (row) =>
          row.collection === 'rejection_reason_note_maps' &&
          row.projection?.note_key === 1,
      );
      expect(maps?.projection).toEqual({ note_key: 1, type: 1, _id: 0 });
    });
  });
});
