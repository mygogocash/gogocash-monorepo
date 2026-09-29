import { readScreenWithModules } from "./splitScreenSources";

/**
 * CustomerAuthScreen plus every module split out of it (sections, styles,
 * helpers), for source contracts that care what the sign-in surface renders
 * rather than which file holds it. Auth logic stays in the screen itself.
 */
export const readCustomerAuthSources = (mobileRoot: string) =>
  readScreenWithModules(
    mobileRoot,
    "src/screens/CustomerAuthScreen.tsx",
    "src/screens/customerAuth",
  );
