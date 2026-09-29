import fs from "node:fs";
import path from "node:path";

/**
 * Screens split into modules, by screen path: the directory their extracted
 * modules (sections, styles, helpers, view-models) live in.
 */
const SPLIT_SCREENS: Readonly<Record<string, string>> = {
  "src/screens/CustomerAuthScreen.tsx": "src/screens/customerAuth",
  "src/screens/CustomerHomeScreen.tsx": "src/screens/home",
  "src/screens/CustomerMoneyActionScreen.tsx":
    "src/screens/customerMoneyAction",
  "src/screens/CustomerQuestScreen.tsx": "src/screens/customerQuest",
  "src/screens/CustomerShopDetailScreen.tsx": "src/screens/customerShopDetail",
};

/**
 * A screen plus every .ts/.tsx module directly in `moduleDir`, sorted, joined
 * with newlines — so a source contract reads what the surface renders rather
 * than which file holds it.
 */
export function readScreenWithModules(
  mobileRoot: string,
  screen: string,
  moduleDir: string,
) {
  const modules = fs
    .readdirSync(path.join(mobileRoot, moduleDir))
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
    .sort()
    .map((file) => path.join(moduleDir, file));
  return [screen, ...modules]
    .map((file) => fs.readFileSync(path.join(mobileRoot, file), "utf8"))
    .join("\n");
}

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
  const moduleDir = SPLIT_SCREENS[relativePath];
  return moduleDir
    ? readScreenWithModules(mobileRoot, relativePath, moduleDir)
    : fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}
