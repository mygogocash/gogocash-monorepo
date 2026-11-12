/**
 * #2867: the Mixed id paths, counted one collection at a time.
 *
 * `mixed-object-id-strings.ts` counts the string ids on every listed path in
 * one run. The card switches one collection per PR, each after its own count,
 * so this module adds what that plan needs on top of the same count:
 *
 * - a plan that groups the listed paths by collection and leaves the
 *   founder-locked ones out, listing them for the founder instead;
 * - one count per planned collection, each reported as soon as it is done, so
 *   a run that is cut short still shows what finished;
 * - a verdict per collection. `ready` needs every count to have come back and
 *   to be 0 (no string, no other value). A timeout, a missing collection or a
 *   collection with no counted path never reads as zero.
 *
 * Read only, like the count it wraps. The plan hands that count only the rows
 * of planned collections, so a founder-locked collection cannot be reached
 * from here. `ready` is one database's answer: a switch needs it from preview
 * and from production.
 */
import type { MixedObjectIdPath } from './mixed-object-id-paths';
import {
  countMixedObjectIdStrings,
  parseMixedIdCountArgs,
  type MixedIdCollectionCount,
  type MixedIdCountDb,
} from './mixed-object-id-strings';

const TAG = '[count-mixed-object-id-collections]';

/**
 * The collections whose schema file a `founderLocked` rule in
 * scripts/risk-tier.config.json covers: everything declared under point/ and
 * withdraw/ (the folders the founder named), the referral schema files and
 * admin/wallets. The API image carries no scripts/risk-tier.config.json, so
 * the tool keeps this snapshot and the spec runs the real gate's decision over
 * every row, failing when the two differ. Remove a name in the change that
 * switches the collection's last path.
 */
export const FOUNDER_LOCKED_MIXED_ID_COLLECTIONS: readonly string[] = [
  'brand_terms_versions',
  'conversions',
  'gogopass_benefit_redemptions',
  'points',
  'quest_media_cleanup',
  'quest_media_write_commands',
  'quest_task_activities',
  'referralclaims',
  'referralcodeentries',
  'referralpayouts',
  'referralshares',
  'referralvisits',
  'socialrewards',
  'user_contact_otps',
  'walletadjustments',
  'withdraw_fee_coupon_redemptions',
  'withdrawmethods',
  'withdraws',
];

export type MixedIdCollectionPlan = {
  collection: string;
  /** Schema files, relative to apps/api/src, that declare its paths. */
  schemaFiles: string[];
  paths: string[];
};

export type MixedIdPlan = {
  /** The collections to count, by name. */
  planned: MixedIdCollectionPlan[];
  /** Founder-locked collections the tool leaves out, by name. */
  lockedLeftOut: MixedIdCollectionPlan[];
  /** The rows of the planned collections: the only rows a count is given. */
  rows: MixedObjectIdPath[];
  /** The `--collection` names that narrowed the plan, if any. */
  selected: string[];
};

/**
 * Group the rows by collection. A founder-locked collection goes to
 * `lockedLeftOut` and its rows are not kept. `only` narrows `planned` to the
 * named collections; naming a locked or an unlisted one is refused.
 */
export function planMixedIdCollections(
  rows: readonly MixedObjectIdPath[],
  options: {
    lockedCollections?: readonly string[];
    only?: readonly string[];
  } = {},
): MixedIdPlan {
  const locked = new Set(
    options.lockedCollections ?? FOUNDER_LOCKED_MIXED_ID_COLLECTIONS,
  );
  const only = options.only ?? [];
  const byCollection = new Map<string, MixedObjectIdPath[]>();
  for (const row of rows) {
    byCollection.set(row.collection, [
      ...(byCollection.get(row.collection) ?? []),
      row,
    ]);
  }
  for (const name of only) {
    if (!byCollection.has(name)) {
      throw new Error(`--collection=${name} is not a listed collection.`);
    }
    if (locked.has(name)) {
      throw new Error(
        `--collection=${name} is founder-locked: this tool leaves it out.`,
      );
    }
  }
  const describe = (
    collection: string,
    group: readonly MixedObjectIdPath[],
  ): MixedIdCollectionPlan => ({
    collection,
    schemaFiles: [...new Set(group.map((row) => row.file))].sort(),
    paths: group.map((row) => row.path),
  });
  const plan: MixedIdPlan = {
    planned: [],
    lockedLeftOut: [],
    rows: [],
    selected: [...only],
  };
  for (const collection of [...byCollection.keys()].sort()) {
    const group = byCollection.get(collection) ?? [];
    if (locked.has(collection)) {
      plan.lockedLeftOut.push(describe(collection, group));
    } else if (only.length === 0 || only.includes(collection)) {
      plan.planned.push(describe(collection, group));
      plan.rows.push(...group);
    }
  }
  return plan;
}

export type MixedIdVerdict =
  'ready' | 'backfill' | 'inspect' | 'incomplete' | 'not-found';

const VERDICTS: readonly MixedIdVerdict[] = [
  'ready',
  'backfill',
  'inspect',
  'incomplete',
  'not-found',
];

const VERDICT_MEANING: Record<MixedIdVerdict, string> = {
  ready:
    '0 string and 0 other values on every path, every count came back. Data only: a switch PR may follow once the other environment agrees and it lists every filter that passes a path a string id',
  backfill: 'string ids are stored: expand, backfill, then switch',
  inspect:
    'values that are neither string, ObjectId nor null: look at them before any switch',
  incomplete:
    'a count timed out or nothing was counted: re-run this collection alone with a larger --max-time-ms',
  'not-found':
    'this database has no such collection: check the name, or it is unused here',
};

const isPositive = (count: number | 'timeout'): boolean =>
  typeof count === 'number' && count > 0;

/**
 * What one collection's counts allow. A value that blocks a switch wins over a
 * count that timed out, `inspect` over `backfill`, and `ready` only when every
 * count of every path is a number and no string or other value was found.
 */
export function verdictForCollection(
  entry: MixedIdCollectionCount,
): MixedIdVerdict {
  if (!entry.found) return 'not-found';
  if (entry.paths.some((path) => isPositive(path.other))) return 'inspect';
  if (entry.paths.some((path) => isPositive(path.string))) return 'backfill';
  const allCounted =
    entry.paths.length > 0 &&
    entry.paths.every(
      (path) =>
        path.string === 0 &&
        path.other === 0 &&
        typeof path.objectId === 'number',
    );
  return allCounted ? 'ready' : 'incomplete';
}

export type MixedIdCollectionResult = MixedIdCollectionCount & {
  verdict: MixedIdVerdict;
};

/**
 * Count each planned collection on its own, in name order, and hand each result
 * to `onResult` as soon as it is done. A count that hits the time limit makes
 * that collection `incomplete`. Any other failure stops the run (the results
 * already reported stand).
 */
export async function countPlannedCollections(
  db: MixedIdCountDb,
  plan: MixedIdPlan,
  options: { maxTimeMS: number },
  onResult?: (result: MixedIdCollectionResult) => void,
): Promise<MixedIdCollectionResult[]> {
  const results: MixedIdCollectionResult[] = [];
  for (const { collection } of plan.planned) {
    const report = await countMixedObjectIdStrings(db, plan.rows, {
      maxTimeMS: options.maxTimeMS,
      collection,
    });
    const entry = report.collections[0];
    const result: MixedIdCollectionResult = {
      verdict: verdictForCollection(entry),
      ...entry,
    };
    results.push(result);
    onResult?.(result);
  }
  return results;
}

export type MixedIdCollectionsOptions = {
  /** Count for real. Without it the tool prints its plan and contacts nothing. */
  run: boolean;
  confirmTarget: string | null;
  collections: string[];
  maxTimeMS: number;
};

/**
 * Flags: `--run`, `--confirm-target=<hosts>/<database>` (required with
 * `--run`), `--collection=<name>` (repeatable), `--max-time-ms=<1000..3600000>`
 * and `--dry-run` (the default, accepted alone). Anything else is refused: this
 * tool never writes.
 */
export function parseMixedIdCollectionsArgs(
  argv: readonly string[],
): MixedIdCollectionsOptions {
  const options: MixedIdCollectionsOptions = {
    run: false,
    confirmTarget: null,
    collections: [],
    maxTimeMS: parseMixedIdCountArgs([]).maxTimeMS,
  };
  let dryRun = false;
  for (const arg of argv) {
    if (arg === '--run') {
      options.run = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('--collection=')) {
      const name = arg.slice('--collection='.length).trim();
      if (!name) throw new Error('--collection needs a collection name.');
      if (!options.collections.includes(name)) options.collections.push(name);
    } else if (arg.startsWith('--confirm-target=')) {
      options.confirmTarget = parseMixedIdCountArgs([arg]).confirmTarget;
    } else if (arg.startsWith('--max-time-ms=')) {
      options.maxTimeMS = parseMixedIdCountArgs([arg]).maxTimeMS;
    } else {
      throw new Error(
        `Unknown flag ${arg}. This tool only reads, so it takes no --apply, --write or --fix.`,
      );
    }
  }
  if (dryRun && options.run) {
    throw new Error(
      '--dry-run and --run cannot be combined: a dry run is the default.',
    );
  }
  return options;
}

const pathTotal = (entries: readonly MixedIdCollectionPlan[]): number =>
  entries.reduce((sum, entry) => sum + entry.paths.length, 0);

const planLine = (entry: MixedIdCollectionPlan): string =>
  `  ${entry.collection}  ${entry.paths.join(', ')}  ${entry.schemaFiles.join(', ')}`;

/** The plan as text: what a run would count, and what it leaves for the founder. */
export function formatMixedIdDryRun(plan: MixedIdPlan): string {
  const narrowed = plan.selected.length
    ? `, narrowed by --collection to ${plan.selected.join(', ')}`
    : '';
  return [
    `${TAG} mode: DRY RUN. Nothing is counted and no database is contacted.`,
    `Planned collections: ${plan.planned.length} (paths: ${pathTotal(plan.planned)})${narrowed}`,
    `Left out as founder-locked collections: ${plan.lockedLeftOut.length} (paths: ${pathTotal(plan.lockedLeftOut)})`,
    '',
    'PLANNED (each is counted on its own, read only)',
    ...plan.planned.map(planLine),
    '',
    'FOUNDER-LOCKED, LEFT OUT (for the founder: this tool never counts them)',
    ...plan.lockedLeftOut.map(planLine),
    '',
    'To count: MONGO_URI=<read-only uri naming its database> npm run audit:mixed-object-id-collections -w gogocash-api -- --run --confirm-target=<hosts>/<database>',
    'In the API image: cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/count-mixed-object-id-collections.ts --run --confirm-target=<hosts>/<database>',
    'Narrow it with --collection=<name> (repeatable). A collection that timed out: --collection=<name> --max-time-ms=600000.',
    'The founder counts a locked collection with audit:mixed-object-id-strings --collection=<name>, with readPreference=secondaryPreferred added to its MONGO_URI so it does not read the primary.',
    '',
    'Verdicts:',
    ...VERDICTS.map(
      (verdict) => `  ${verdict.padEnd(10)} ${VERDICT_MEANING[verdict]}`,
    ),
  ].join('\n');
}

/**
 * One line for one counted collection. Each path keeps its own counts: one
 * document can hold a string on two paths, so a sum could exceed the documents.
 * The document count is an estimate (`estimatedDocumentCount`).
 */
export function formatMixedIdResultLine(
  result: MixedIdCollectionResult,
): string {
  const label = result.verdict.padEnd(10);
  if (!result.found) {
    return `${label} ${result.collection}  (no such collection in this database)`;
  }
  const paths = result.paths
    .map(
      (path) =>
        `${path.path}: string=${path.string} objectId=${path.objectId} other=${path.other}`,
    )
    .join('; ');
  return `${label} ${result.collection}  estimatedDocuments=${result.total}  ${paths}`;
}

/** The verdict totals, the ready collections and what to re-run. */
export function formatMixedIdSummary(
  results: readonly MixedIdCollectionResult[],
  plan: MixedIdPlan,
): string {
  const named = (verdict: MixedIdVerdict): string[] =>
    results
      .filter((result) => result.verdict === verdict)
      .map((result) => result.collection);
  const totals = VERDICTS.map(
    (verdict) => `${verdict}=${named(verdict).length}`,
  ).join(' ');
  const ready = named('ready');
  const incomplete = named('incomplete');
  const lines = [
    `${TAG} summary: ${totals}; counted ${results.length} of ${plan.planned.length} planned collections; founder-locked left out: ${plan.lockedLeftOut.length}`,
    `ready in this database: ${ready.length ? ready.join(', ') : 'none'}`,
  ];
  if (incomplete.length) {
    lines.push(
      `re-run alone: ${incomplete.map((name) => `--collection=${name}`).join(' ')} --max-time-ms=600000`,
    );
  }
  lines.push(
    'A switch needs ready here and on the other environment (preview and production), and its PR lists every filter that passes a path a string id. Count again just before the deploy: a count is a point in time.',
  );
  return lines.join('\n');
}

/** The JSON a run prints on stdout: counts and verdicts only, no id or value. */
export function buildMixedIdReport(
  target: string,
  plan: MixedIdPlan,
  results: readonly MixedIdCollectionResult[],
) {
  return {
    target,
    mode: 'READ ONLY',
    planned: plan.planned.length,
    ready: results
      .filter((result) => result.verdict === 'ready')
      .map((result) => result.collection),
    results,
    founderLockedLeftOut: plan.lockedLeftOut.map((entry) => ({
      collection: entry.collection,
      schemaFiles: entry.schemaFiles,
      pathCount: entry.paths.length,
    })),
  };
}
