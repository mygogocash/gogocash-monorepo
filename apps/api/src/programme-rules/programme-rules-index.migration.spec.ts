import {
  PROGRAMME_RULES_REQUIRED_INDEXES,
  migrateProgrammeRulesIndexes,
  type ProgrammeRulesIndexInfo,
} from './programme-rules-index.migration';
import {
  PROGRAMME_RULES_COLLECTION,
  PROGRAMME_RULES_SEQUENCE_INDEX,
  ProgrammeRulesRecordSchema,
} from './schemas/programme-rules-record.schema';

function fakeDatabase(initial: ProgrammeRulesIndexInfo[] | 'missing') {
  let indexes: ProgrammeRulesIndexInfo[] | null =
    initial === 'missing' ? null : [...initial];
  const createIndex = jest.fn(
    (key: Record<string, 1 | -1>, options: Record<string, unknown>) => {
      indexes = [...(indexes ?? [{ name: '_id_', key: { _id: 1 } }])];
      indexes.push({ key, ...options } as ProgrammeRulesIndexInfo);
      return Promise.resolve(options.name);
    },
  );
  const collection = jest.fn(() => ({
    createIndex,
    indexes: () =>
      indexes === null
        ? Promise.reject(
            Object.assign(new Error('ns does not exist'), {
              code: 26,
              codeName: 'NamespaceNotFound',
            }),
          )
        : Promise.resolve(indexes),
  }));
  return { database: { collection }, collection, createIndex };
}

describe('programme_rules index (#3130 slice D)', () => {
  it('matches the index the schema declares, with auto index creation off', () => {
    expect(ProgrammeRulesRecordSchema.get('autoIndex')).toBe(false);
    expect(
      ProgrammeRulesRecordSchema.indexes().map(([key, options]) => ({
        name: options?.name,
        key,
        unique: options?.unique,
      })),
    ).toEqual(
      PROGRAMME_RULES_REQUIRED_INDEXES.map(({ name, key, unique }) => ({
        name,
        key,
        unique,
      })),
    );
  });

  it('dry run reports a missing collection without writing', async () => {
    const { database, createIndex, collection } = fakeDatabase('missing');

    const report = await migrateProgrammeRulesIndexes(database, {
      apply: false,
    });

    expect(collection).toHaveBeenCalledWith(PROGRAMME_RULES_COLLECTION);
    expect(report).toEqual({
      ready: false,
      indexes: [
        {
          action: 'missing',
          collection: PROGRAMME_RULES_COLLECTION,
          name: PROGRAMME_RULES_SEQUENCE_INDEX,
          ready: false,
        },
      ],
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('apply creates the unique index and verifies it', async () => {
    const { database, createIndex } = fakeDatabase('missing');

    const report = await migrateProgrammeRulesIndexes(database, {
      apply: true,
    });

    expect(createIndex).toHaveBeenCalledWith(
      { source: 1, programme_id: 1, kind: 1, sequence: -1 },
      { name: PROGRAMME_RULES_SEQUENCE_INDEX, unique: true },
    );
    expect(report.ready).toBe(true);
    expect(report.indexes[0].action).toBe('created');
  });

  it('reports a same-name index with other options as a conflict and never replaces it', async () => {
    const { database, createIndex } = fakeDatabase([
      {
        name: PROGRAMME_RULES_SEQUENCE_INDEX,
        key: { source: 1, programme_id: 1, kind: 1, sequence: -1 },
      },
    ]);

    const report = await migrateProgrammeRulesIndexes(database, {
      apply: true,
    });

    expect(report.indexes[0]).toMatchObject({
      action: 'conflict',
      ready: false,
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('reports ready when the index already exists', async () => {
    const { database } = fakeDatabase([
      {
        name: PROGRAMME_RULES_SEQUENCE_INDEX,
        key: { source: 1, programme_id: 1, kind: 1, sequence: -1 },
        unique: true,
      },
    ]);

    await expect(
      migrateProgrammeRulesIndexes(database, { apply: false }),
    ).resolves.toMatchObject({ ready: true });
  });
});
