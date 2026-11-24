import { lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  CALL_SITE_INVENTORY_MARKDOWN_PATH,
  CALL_SITE_ROWS_PATH,
  CALL_SITE_SHARDS_DIR,
  CALL_SITE_TOTALS_JSON_PATH,
  callSiteShardPath,
  callSiteShards,
  renderCallSiteInventoryMarkdown,
  serializeCallSiteRows,
  serializeCallSiteShard,
  serializeCallSiteTotals,
  type CallSite,
  type CallSiteInventory,
} from './call-site-inventory';
import { listShardSourceFiles } from './inventory-rows';
import {
  renderStage1ModulesMarkdown,
  serializeStage1Rows,
  serializeStage1Totals,
  STAGE_1_MODULES_MARKDOWN_PATH,
  STAGE_1_ROWS_PATH,
  STAGE_1_TOTALS_JSON_PATH,
  type Stage1Inputs,
  type Stage1Modules,
} from './stage-1-modules';

/**
 * The six whole-API files a `--totals` run writes besides the shards (#6982).
 * The generator script writes exactly this list when `--totals` is set, so
 * which files that run writes, and with which text, is decided here.
 */
export function callSiteTotalsFiles(
  inventory: CallSiteInventory & { sites: CallSite[] },
  table: Stage1Modules,
  inputs: Stage1Inputs,
): { path: string; text: string }[] {
  return [
    { path: CALL_SITE_ROWS_PATH, text: serializeCallSiteRows(inventory) },
    { path: STAGE_1_ROWS_PATH, text: serializeStage1Rows(table) },
    {
      path: CALL_SITE_TOTALS_JSON_PATH,
      text: serializeCallSiteTotals(inventory),
    },
    {
      path: CALL_SITE_INVENTORY_MARKDOWN_PATH,
      text: renderCallSiteInventoryMarkdown(inventory),
    },
    { path: STAGE_1_TOTALS_JSON_PATH, text: serializeStage1Totals(table) },
    {
      path: STAGE_1_MODULES_MARKDOWN_PATH,
      text: renderStage1ModulesMarkdown(table, inputs),
    },
  ];
}

/**
 * The files a run of `npm run audit:call-sites -w gogocash-api` writes.
 * The plain command writes one shard per source file under
 * `docs/migration/call-sites/`. The guard specs check those shards.
 * `totals` also writes the two rows files, the two pages and the two totals
 * files. Those hold whole-API numbers, so only whoever ends a merge batch
 * regenerates them. The specs compare each text in `callSiteTotalsFiles`
 * with a fresh scan. A stale copy of those six files on disk is not a failure.
 * The shards go under `dir`; the six whole-API files keep their paths.
 */
export function listsToWrite(
  inventory: CallSiteInventory & { sites: CallSite[] },
  table: Stage1Modules,
  inputs: Stage1Inputs,
  totals: boolean,
  dir: string = CALL_SITE_SHARDS_DIR,
): { path: string; text: string }[] {
  const shards = callSiteShards(inventory.sites, inputs.isLocked).map(
    (shard) => ({
      path: callSiteShardPath(shard.file, dir),
      text: serializeCallSiteShard(shard),
    }),
  );
  if (!totals) return shards;
  return [...shards, ...callSiteTotalsFiles(inventory, table, inputs)];
}

/** Shard files on disk whose source file no longer has a model call. */
function callSiteShardsToDelete(
  onDisk: readonly string[],
  sites: readonly CallSite[],
  isLocked: (file: string) => boolean,
): string[] {
  const keep = new Set(
    callSiteShards(sites, isLocked).map((shard) => shard.file),
  );
  return onDisk.filter((file) => !keep.has(file));
}

/**
 * The shard half of a plain run (#6982): writes one shard per source file
 * under `dir`, then deletes the shard of a source file that has no model
 * call any more. Returns the number of shard files written.
 *
 * Nothing is written before the whole folder is listed. `mkdirSync` and
 * `writeFileSync` follow a symbolic link, so a symbolic link at `dir` or
 * anywhere under it throws first, and no write follows a link out of the
 * folder. A missing `dir` is an empty folder: the writes create it. The link
 * check before each delete runs after the listing has refused every link it
 * met, so it only stops a link made while the run writes.
 */
export function writeCallSiteShards(
  inventory: CallSiteInventory & { sites: CallSite[] },
  table: Stage1Modules,
  inputs: Stage1Inputs,
  dir: string = CALL_SITE_SHARDS_DIR,
): number {
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`refusing a symbolic link: ${dir}`);
  }
  const onDisk = listShardSourceFiles(dir);
  const files = listsToWrite(inventory, table, inputs, false, dir);
  for (const file of files) {
    mkdirSync(path.dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.text);
  }
  for (const file of callSiteShardsToDelete(
    onDisk,
    inventory.sites,
    inputs.isLocked,
  )) {
    const full = callSiteShardPath(file, dir);
    if (lstatSync(full).isSymbolicLink()) {
      throw new Error(`refusing a symbolic link: ${full}`);
    }
    unlinkSync(full);
  }
  return files.length;
}
