import {
  migrateRejectionReasonIndexes,
  REJECTION_REASON_REQUIRED_INDEXES,
  rejectionReasonIndexMatches,
  type RejectionReasonIndexInfo,
} from './rejection-reason-index.migration';
import {
  REJECTION_REASON_NOTE_MAP_COLLECTION,
  RejectionReasonNoteMapSchema,
} from './schemas/rejection-reason-note-map.schema';
import {
  UNMAPPED_REJECTION_NOTE_COLLECTION,
  UnmappedRejectionNoteSchema,
} from './schemas/unmapped-rejection-note.schema';

/** In-memory collections that behave like the driver for these calls. */
function fakeDatabase(
  initial: Record<string, RejectionReasonIndexInfo[]> = {},
) {
  const store = new Map<string, RejectionReasonIndexInfo[] | null>();
  for (const [name, indexes] of Object.entries(initial)) {
    store.set(name, [...indexes]);
  }
  const createIndex = jest.fn();
  const collection = jest.fn((name: string) => ({
    createIndex: (
      key: Record<string, 1 | -1>,
      options: Record<string, unknown>,
    ) => {
      createIndex(name, key, options);
      const current = store.get(name) ?? [{ name: '_id_', key: { _id: 1 } }];
      store.set(name, [
        ...current,
        { key, ...options } as RejectionReasonIndexInfo,
      ]);
      return Promise.resolve(options.name);
    },
    indexes: () => {
      const current = store.get(name);
      return current
        ? Promise.resolve(current)
        : Promise.reject(
            Object.assign(new Error('ns does not exist'), {
              code: 26,
              codeName: 'NamespaceNotFound',
            }),
          );
    },
  }));
  return { database: { collection }, createIndex };
}

const declared = (
  collection: string,
  schema: {
    indexes(): [Record<string, unknown>, Record<string, unknown>?][];
  },
) =>
  schema.indexes().map(([key, options]) => ({
    collection,
    name: options?.name,
    key,
    ...(options?.unique ? { unique: true } : {}),
  }));

describe('rejection-reason index contract (#3131)', () => {
  it('covers every index the two schemas declare, name for name', () => {
    expect([
      ...declared(
        UNMAPPED_REJECTION_NOTE_COLLECTION,
        UnmappedRejectionNoteSchema as never,
      ),
      ...declared(
        REJECTION_REASON_NOTE_MAP_COLLECTION,
        RejectionReasonNoteMapSchema as never,
      ),
    ]).toEqual(REJECTION_REASON_REQUIRED_INDEXES);
  });

  it('does not accept a note-key index without its unique option', () => {
    const required = REJECTION_REASON_REQUIRED_INDEXES[0];
    expect(
      rejectionReasonIndexMatches(
        { name: required.name, key: { ...required.key }, unique: true },
        required,
      ),
    ).toBe(true);
    expect(
      rejectionReasonIndexMatches(
        { name: required.name, key: { ...required.key } },
        required,
      ),
    ).toBe(false);
  });
});

describe('migrateRejectionReasonIndexes (#3131)', () => {
  it('dry-run on missing collections reports every index missing and writes nothing', async () => {
    const { database, createIndex } = fakeDatabase();

    const report = await migrateRejectionReasonIndexes(database, {
      apply: false,
    });

    expect(report.ready).toBe(false);
    expect(report.indexes.map((row) => row.action)).toEqual([
      'missing',
      'missing',
      'missing',
    ]);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('apply creates the missing indexes, verifies them, and a re-run is all ready', async () => {
    const { database, createIndex } = fakeDatabase();

    const applied = await migrateRejectionReasonIndexes(database, {
      apply: true,
    });
    expect(applied.ready).toBe(true);
    expect(applied.indexes.map((row) => row.action)).toEqual([
      'created',
      'created',
      'created',
    ]);
    expect(createIndex).toHaveBeenCalledWith(
      UNMAPPED_REJECTION_NOTE_COLLECTION,
      { note_key: 1 },
      { name: 'uniq_unmapped_rejection_note_key', unique: true },
    );

    createIndex.mockClear();
    const rerun = await migrateRejectionReasonIndexes(database, {
      apply: true,
    });
    expect(rerun.indexes.every((row) => row.action === 'ready')).toBe(true);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('reports a same-key index with other options as a conflict and never replaces it', async () => {
    const { database, createIndex } = fakeDatabase({
      [UNMAPPED_REJECTION_NOTE_COLLECTION]: [
        { name: '_id_', key: { _id: 1 } },
        { name: 'note_key_1', key: { note_key: 1 } },
      ],
    });

    const report = await migrateRejectionReasonIndexes(database, {
      apply: true,
    });

    expect(report.ready).toBe(false);
    expect(report.indexes[0]).toEqual({
      action: 'conflict',
      collection: UNMAPPED_REJECTION_NOTE_COLLECTION,
      name: 'uniq_unmapped_rejection_note_key',
      ready: false,
    });
    expect(createIndex).not.toHaveBeenCalledWith(
      UNMAPPED_REJECTION_NOTE_COLLECTION,
      { note_key: 1 },
      expect.anything(),
    );
  });
});
