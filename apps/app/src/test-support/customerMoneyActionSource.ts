import fs from "node:fs";
import path from "node:path";

const MONEY_ACTION_DIR = "src/screens/customerMoneyAction";
const MONEY_ACTION_SCREEN = "src/screens/CustomerMoneyActionScreen.tsx";

function listMoneyActionModuleFiles(mobileRoot: string) {
  return fs
    .readdirSync(path.join(mobileRoot, MONEY_ACTION_DIR))
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
    .sort()
    .map((file) => path.join(MONEY_ACTION_DIR, file));
}

/**
 * CustomerMoneyActionScreen plus every module split out of it (sections,
 * styles, copy), for source contracts that care what the withdraw and payout
 * method surfaces render rather than which file holds it. Money logic (amount
 * parsing, fees, submission, idempotency) stays in the screen itself.
 */
export function readCustomerMoneyActionSources(mobileRoot: string) {
  return [MONEY_ACTION_SCREEN, ...listMoneyActionModuleFiles(mobileRoot)]
    .map((file) => fs.readFileSync(path.join(mobileRoot, file), "utf8"))
    .join("\n");
}
