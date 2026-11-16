import {
  byCodeUnit,
  countMongoFeatures,
  DEFINITIONS,
  MONGO_FEATURE_INVENTORY_MARKDOWN_PATH,
  MONGO_FEATURE_ROWS_PATH,
  MONGO_FEATURE_TOTALS_JSON_PATH,
  renderMongoFeatureInventoryMarkdown,
  type AggregationSite,
  type CountedUse,
  type ExpiryIndexSite,
  type MongoFeatureInventory,
  type RawDriverSite,
} from './mongo-feature-inventory';
import { serializeRows } from './inventory-rows';

/**
 * The Mongo feature inventory as rows (#6667). One row per source file that
 * has at least one entry, sorted by `file` in the order the scan walks the
 * tree (see `byWalkOrder`). A row holds that file's entries of the four
 * lists, in the order the scan gives them, without the repeated `file` key. A list with no entry in the file is left out of the row (the
 * reader treats a missing list as empty). The whole-API `definitions` and
 * `counts` are not in the rows: the reader takes the definitions from the code
 * and recomputes the counts from the rows.
 */
export type MongoFeatureRow = {
  file: string;
  aggregations?: Omit<AggregationSite, 'file'>[];
  rawDriverCalls?: Omit<RawDriverSite, 'file'>[];
  expiryIndexes?: Omit<ExpiryIndexSite, 'file'>[];
  countedUses?: Omit<CountedUse, 'file'>[];
};

/**
 * The order the scan walks the tree in: folder by folder, each folder's
 * entries by name. It is not a plain string order (`notification/x.ts` comes
 * before `notification-campaign/y.ts`), and the lists of a fresh scan are in
 * this order, so the rows are too.
 */
function byWalkOrder(a: string, b: string): number {
  const left = a.split('/');
  const right = b.split('/');
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const order = byCodeUnit(left[i], right[i]);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

const LISTS = [
  'aggregations',
  'rawDriverCalls',
  'expiryIndexes',
  'countedUses',
] as const;

export function toMongoFeatureRows(
  inventory: MongoFeatureInventory,
): MongoFeatureRow[] {
  const rows = new Map<string, MongoFeatureRow>();
  for (const list of LISTS) {
    for (const { file, ...entry } of inventory[list]) {
      const row = rows.get(file) ?? { file };
      rows.set(file, row);
      ((row[list] ??= []) as object[]).push(entry);
    }
  }
  // Keys in the order of `LISTS`, whatever order the lists were met in.
  return [...rows.values()]
    .sort((a, b) => byWalkOrder(a.file, b.file))
    .map((row) => ({
      file: row.file,
      ...Object.fromEntries(
        LISTS.filter((list) => row[list]).map((list) => [list, row[list]]),
      ),
    }));
}

export function serializeMongoFeatureRows(
  inventory: MongoFeatureInventory,
): string {
  return serializeRows(toMongoFeatureRows(inventory));
}

/** The full inventory a fresh scan returns, rebuilt from the rows. */
export function fromMongoFeatureRows(
  rows: readonly MongoFeatureRow[],
): MongoFeatureInventory {
  const ordered = [...rows].sort((a, b) => byWalkOrder(a.file, b.file));
  const take = <K extends (typeof LISTS)[number]>(list: K) =>
    ordered.flatMap((row) =>
      (row[list] ?? []).map((entry) => ({ file: row.file, ...entry })),
    );
  const aggregations = take('aggregations') as AggregationSite[];
  const rawDriverCalls = take('rawDriverCalls') as RawDriverSite[];
  const expiryIndexes = take('expiryIndexes') as ExpiryIndexSite[];
  // The scan sorts these by kind, then file, then enclosing function, and
  // writes `kind` before `file`: the keys are put back in that order, so the
  // rebuilt inventory is the scan's, text for text.
  const countedUses = (take('countedUses') as CountedUse[])
    .map(({ kind, file, ...rest }) => ({ kind, file, ...rest }))
    .sort(
      (a, b) =>
        byCodeUnit(a.kind, b.kind) ||
        byCodeUnit(a.file, b.file) ||
        byCodeUnit(a.enclosing, b.enclosing),
    );
  return {
    definitions: DEFINITIONS,
    counts: countMongoFeatures({
      aggregations,
      rawDriverCalls,
      expiryIndexes,
      countedUses,
    }),
    aggregations,
    rawDriverCalls,
    expiryIndexes,
    countedUses,
  };
}

/** The totals file: `definitions` and `counts`, written only with `--totals`. */
function serializeMongoFeatureTotals(inventory: MongoFeatureInventory): string {
  const { definitions, counts } = inventory;
  return `${JSON.stringify({ definitions, counts }, null, 2)}\n`;
}

/**
 * The files a run of `npm run audit:mongo-feature-inventory -w gogocash-api`
 * writes. The plain command writes the rows file, which every Part regenerates
 * and a spec checks. `totals` adds the totals file and the page, which hold
 * whole-API numbers and are written only by whoever ends a merge batch; no
 * spec compares them.
 */
export function mongoFeatureListsToWrite(
  inventory: MongoFeatureInventory,
  totals: boolean,
): { path: string; text: string }[] {
  const rows = [
    {
      path: MONGO_FEATURE_ROWS_PATH,
      text: serializeMongoFeatureRows(inventory),
    },
  ];
  if (!totals) return rows;
  return [
    ...rows,
    {
      path: MONGO_FEATURE_TOTALS_JSON_PATH,
      text: serializeMongoFeatureTotals(inventory),
    },
    {
      path: MONGO_FEATURE_INVENTORY_MARKDOWN_PATH,
      text: renderMongoFeatureInventoryMarkdown(inventory),
    },
  ];
}
