import { readScreenWithModules } from "./splitScreenSources";

/**
 * CustomerQuestScreen plus every module split out of it (sections, styles,
 * helpers), for source contracts that care what the quest surface renders
 * rather than which file holds it. Quest state, resource hooks and telemetry
 * stay in the screen itself.
 */
export const readCustomerQuestSources = (mobileRoot: string) =>
  readScreenWithModules(
    mobileRoot,
    "src/screens/CustomerQuestScreen.tsx",
    "src/screens/customerQuest",
  );
