import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const questDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const questTableDir = resolve(questDir, "questTable");

const MODULE = /\.tsx?$/;
const TEST = /\.test\.tsx?$/;

/**
 * QuestTable's whole source for the source-signal tests: the `QuestTable.tsx`
 * entry followed by every module under `questTable/` in file-name order.
 * The component was split across these modules, so a signal the tests look
 * for may live in any of them.
 */
export function readQuestTableSource(): string {
  const modules = readdirSync(questTableDir)
    .filter((name) => MODULE.test(name) && !TEST.test(name))
    .sort()
    .map((name) => readFileSync(resolve(questTableDir, name), "utf8"));
  return [
    readFileSync(resolve(questDir, "QuestTable.tsx"), "utf8"),
    ...modules,
  ].join("\n");
}
