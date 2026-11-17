import {
  fromMongoFeatureRows,
  mongoFeatureListsToWrite,
  serializeMongoFeatureRows,
  toMongoFeatureRows,
} from './mongo-feature-rows';
import {
  MONGO_FEATURE_INVENTORY_MARKDOWN_PATH,
  MONGO_FEATURE_ROWS_PATH,
  MONGO_FEATURE_TOTALS_JSON_PATH,
  scanMongoFeatures,
  type MongoFeatureInventory,
} from './mongo-feature-inventory';
import { parseRows } from './inventory-rows';

const roundTrip = (inventory: MongoFeatureInventory) =>
  fromMongoFeatureRows(parseRows(serializeMongoFeatureRows(inventory)));

const scanFiles = (files: Record<string, string>) =>
  scanMongoFeatures(
    Object.entries(files).map(([file, text]) => ({ file, text })),
  );

const AGG = 'return this.model.aggregate([{ $match: {} }]);';

describe('the Mongo feature rows (#6667)', () => {
  it('rebuilds the scan of the real tree exactly', () => {
    const scan = scanMongoFeatures();
    expect(scan.aggregations.length).toBeGreaterThan(0);
    expect(roundTrip(scan)).toEqual(scan);
    // Text for text, so the key order of every rebuilt entry is the scan's.
    expect(JSON.stringify(roundTrip(scan))).toBe(JSON.stringify(scan));
  });

  it('rebuilds a file whose path has a quote, a backslash and a letter outside ASCII', () => {
    const file = 'apps/api/src/a/a "b" \\ caf\u00e9.service.ts';
    const scan = scanFiles({ [file]: `class A { async a() { ${AGG} } }` });
    expect(scan.aggregations.map((site) => site.file)).toEqual([file]);
    expect(roundTrip(scan)).toEqual(scan);
    expect(serializeMongoFeatureRows(scan).split('\n')).toHaveLength(2);
  });

  it('writes the same text whatever order the lists arrive in', () => {
    const scan = scanFiles({
      'apps/api/src/notification/n.service.ts': `class N { async a() { ${AGG} } }`,
      'apps/api/src/notification-campaign/c.service.ts': `class C { async a() { ${AGG} } }`,
      'apps/api/src/a/a.service.ts': `class A { async a() { ${AGG} } async c() { return this.model.find({ n: { $regex: 'x' } }); } }`,
    });
    const reversed = {
      ...scan,
      aggregations: [...scan.aggregations].reverse(),
      countedUses: [...scan.countedUses].reverse(),
    };
    expect(serializeMongoFeatureRows(reversed)).toBe(
      serializeMongoFeatureRows(scan),
    );
    // A folder comes before a folder whose name starts with it and a hyphen.
    expect(toMongoFeatureRows(scan).map((row) => row.file)).toEqual([
      'apps/api/src/a/a.service.ts',
      'apps/api/src/notification/n.service.ts',
      'apps/api/src/notification-campaign/c.service.ts',
    ]);
  });

  it('rebuilds a file with entries in two lists, and one with entries in one list only', () => {
    const scan = scanFiles({
      'apps/api/src/a/a.service.ts': `class A { async a() { ${AGG} } }`,
      'apps/api/src/b/b.service.ts': `class B { async a() { ${AGG} } async c() { return this.model.find({ n: { $regex: 'x' } }); } }`,
    });
    expect(scan.aggregations).toHaveLength(2);
    expect(scan.countedUses).toHaveLength(1);
    expect(roundTrip(scan)).toEqual(scan);
    expect(toMongoFeatureRows(scan)).toEqual([
      {
        file: 'apps/api/src/a/a.service.ts',
        aggregations: [
          expect.not.objectContaining({ file: expect.anything() }),
        ],
      },
      {
        file: 'apps/api/src/b/b.service.ts',
        aggregations: [expect.anything()],
        countedUses: [expect.objectContaining({ kind: 'pattern-match' })],
      },
    ]);
  });

  it('writes no row, and rebuilds an empty inventory, when nothing is found', () => {
    const scan = scanFiles({
      'apps/api/src/a/a.service.ts': 'class A { async a() { return 1; } }',
    });
    expect(toMongoFeatureRows(scan)).toEqual([]);
    expect(serializeMongoFeatureRows(scan)).toBe('\n');
    expect(roundTrip(scan)).toEqual(scan);
  });

  it('sorts rows by file, one JSON object per line, an empty line between rows', () => {
    const scan = scanFiles({
      'apps/api/src/z/z.service.ts': `class Z { async a() { ${AGG} } }`,
      'apps/api/src/m/m.service.ts': `class M { async a() { ${AGG} } }`,
      'apps/api/src/a/a.service.ts': `class A { async a() { ${AGG} } }`,
    });
    const text = serializeMongoFeatureRows(scan);
    const lines = text.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines.filter((_, i) => i % 2 === 1)).toEqual(['', '', '']);
    expect(
      lines
        .filter((_, i) => i % 2 === 0 && i < 5)
        .map((l) => JSON.parse(l).file),
    ).toEqual([
      'apps/api/src/a/a.service.ts',
      'apps/api/src/m/m.service.ts',
      'apps/api/src/z/z.service.ts',
    ]);
    expect(text.endsWith('}\n')).toBe(true);
  });

  it('keeps the order the scan walks the tree in, so a folder comes before a longer folder name', () => {
    const scan = scanFiles({
      'apps/api/src/notification/n.service.ts': `class N { async a() { ${AGG} } }`,
      'apps/api/src/notification-campaign/c.service.ts': `class C { async a() { ${AGG} } }`,
    });
    // The scan keeps the order of the files it is given; the real scan walks
    // folder by folder, and the rows must hold that same order.
    const walked = {
      ...scan,
      aggregations: [...scan.aggregations],
    };
    expect(toMongoFeatureRows(walked).map((row) => row.file)).toEqual([
      'apps/api/src/notification/n.service.ts',
      'apps/api/src/notification-campaign/c.service.ts',
    ]);
    expect(roundTrip(walked)).toEqual(walked);
  });

  it('omits an empty list from a row', () => {
    const scan = scanFiles({
      'apps/api/src/a/a.service.ts': `class A { async a() { ${AGG} } }`,
    });
    expect(Object.keys(toMongoFeatureRows(scan)[0])).toEqual([
      'file',
      'aggregations',
    ]);
  });

  it('recomputes the counts from the rows, not from a stored number', () => {
    const scan = scanFiles({
      'apps/api/src/a/a.service.ts': `class A { async a() { ${AGG} } }`,
      'apps/api/src/b/b.service.ts': `class B { async a() { ${AGG} } }`,
    });
    const rows = parseRows<{ file: string }>(serializeMongoFeatureRows(scan));
    expect(fromMongoFeatureRows(rows.slice(0, 1)).counts.aggregation).toBe(1);
    expect(fromMongoFeatureRows(rows).counts.aggregation).toBe(2);
  });

  describe('which files a run writes', () => {
    const inventory = scanFiles({
      'apps/api/src/a/a.service.ts': `class A { async a() { ${AGG} } }`,
    });
    const names = (totals: boolean) =>
      mongoFeatureListsToWrite(inventory, totals).map((f) => f.path);

    it('the plain command writes the rows file and nothing else', () => {
      expect(names(false)).toEqual([MONGO_FEATURE_ROWS_PATH]);
      expect(MONGO_FEATURE_ROWS_PATH).toMatch(
        /docs\/migration\/mongo-feature-inventory\.rows\.jsonl$/,
      );
    });

    it('--totals adds exactly the totals file and the page', () => {
      expect(names(true).sort()).toEqual(
        [
          MONGO_FEATURE_ROWS_PATH,
          MONGO_FEATURE_TOTALS_JSON_PATH,
          MONGO_FEATURE_INVENTORY_MARKDOWN_PATH,
        ].sort(),
      );
      expect(MONGO_FEATURE_TOTALS_JSON_PATH).toMatch(
        /mongo-feature-inventory\.totals\.json$/,
      );
    });

    it('the totals file holds the definitions and counts only', () => {
      const totals = mongoFeatureListsToWrite(inventory, true).find(
        (f) => f.path === MONGO_FEATURE_TOTALS_JSON_PATH,
      );
      const parsed = JSON.parse(totals?.text ?? '{}');
      expect(Object.keys(parsed)).toEqual(['definitions', 'counts']);
      expect(parsed.counts.aggregation).toBe(1);
    });
  });
});
