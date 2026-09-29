import fs from "node:fs";
import path from "node:path";

const QUEST_DIR = "src/screens/customerQuest";
const QUEST_SCREEN = "src/screens/CustomerQuestScreen.tsx";

function listQuestModuleFiles(mobileRoot: string) {
  return fs
    .readdirSync(path.join(mobileRoot, QUEST_DIR))
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
    .sort()
    .map((file) => path.join(QUEST_DIR, file));
}

/**
 * CustomerQuestScreen plus every module split out of it (sections, styles,
 * helpers), for source contracts that care what the quest surface renders
 * rather than which file holds it. Quest state, resource hooks and telemetry
 * stay in the screen itself.
 */
export function readCustomerQuestSources(mobileRoot: string) {
  return [QUEST_SCREEN, ...listQuestModuleFiles(mobileRoot)]
    .map((file) => fs.readFileSync(path.join(mobileRoot, file), "utf8"))
    .join("\n");
}
