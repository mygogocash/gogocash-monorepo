import {
  CALL_SITE_INVENTORY_MARKDOWN_PATH,
  CALL_SITE_ROWS_PATH,
  CALL_SITE_TOTALS_JSON_PATH,
  renderCallSiteInventoryMarkdown,
  serializeCallSiteRows,
  serializeCallSiteTotals,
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
 * The files a run of `npm run audit:call-sites -w gogocash-api` writes (#6667).
 * The plain command writes the two rows files, which every Part regenerates
 * and the guard specs check. `totals` adds the files that hold whole-API
 * numbers (the two pages and the two totals files), which only whoever ends a
 * merge batch regenerates and which no spec checks.
 */
export function listsToWrite(
  inventory: CallSiteInventory,
  table: Stage1Modules,
  inputs: Stage1Inputs,
  totals: boolean,
): { path: string; text: string }[] {
  const rows = [
    { path: CALL_SITE_ROWS_PATH, text: serializeCallSiteRows(inventory) },
    { path: STAGE_1_ROWS_PATH, text: serializeStage1Rows(table) },
  ];
  if (!totals) return rows;
  return [
    ...rows,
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
