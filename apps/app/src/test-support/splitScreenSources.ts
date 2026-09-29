import fs from "node:fs";
import path from "node:path";

import { readCustomerAuthSources } from "./customerAuthSource";
import { readCustomerMoneyActionSources } from "./customerMoneyActionSource";
import { readCustomerQuestSources } from "./customerQuestSource";
import { readCustomerShopDetailSources } from "./customerShopDetailSource";

const SPLIT_SCREEN_READERS: Record<string, (mobileRoot: string) => string> = {
  "src/screens/CustomerAuthScreen.tsx": readCustomerAuthSources,
  "src/screens/CustomerMoneyActionScreen.tsx": readCustomerMoneyActionSources,
  "src/screens/CustomerQuestScreen.tsx": readCustomerQuestSources,
  "src/screens/CustomerShopDetailScreen.tsx": readCustomerShopDetailSources,
};

/**
 * Reads a mobile source file by its path relative to the app root. A screen
 * that has been split into modules is read together with every module
 * extracted from it, so a "must not contain" rule cannot be dodged by moving
 * code out of the screen file. Every other path is read as-is.
 */
export function readSourceWithSplitModules(
  mobileRoot: string,
  relativePath: string,
) {
  const reader = SPLIT_SCREEN_READERS[relativePath];
  return reader
    ? reader(mobileRoot)
    : fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}
