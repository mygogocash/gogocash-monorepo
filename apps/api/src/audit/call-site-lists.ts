import {
  CALL_SITE_INVENTORY_MARKDOWN_PATH,
  CALL_SITE_ROWS_PATH,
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
 * The files a run of `npm run audit:call-sites -w gogocash-api` writes.
 * The plain command writes one shard per source file under
 * `docs/migration/call-sites/`. The guard specs check those shards.
 * `totals` also writes the two rows files, the two pages and the two totals
 * files. Those hold whole-API numbers, so only whoever ends a merge batch
 * regenerates them, and no spec compares them.
 */
export function listsToWrite(
  inventory: CallSiteInventory & { sites: CallSite[] },
  table: Stage1Modules,
  inputs: Stage1Inputs,
  totals: boolean,
): { path: string; text: string }[] {
  const shards = callSiteShards(inventory.sites, inputs.isLocked).map(
    (shard) => ({
      path: callSiteShardPath(shard.file),
      text: serializeCallSiteShard(shard),
    }),
  );
  if (!totals) return shards;
  return [
    ...shards,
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
