import { readScreenWithModules } from "./splitScreenSources";

/**
 * CustomerMoneyActionScreen plus every module split out of it (sections,
 * styles, copy), for source contracts that care what the withdraw and payout
 * method surfaces render rather than which file holds it. Money logic (amount
 * parsing, fees, submission, idempotency) stays in the screen itself.
 */
export const readCustomerMoneyActionSources = (mobileRoot: string) =>
  readScreenWithModules(
    mobileRoot,
    "src/screens/CustomerMoneyActionScreen.tsx",
    "src/screens/customerMoneyAction",
  );
