import fs from "node:fs";
import path from "node:path";

import { readScreenWithModules } from "./splitScreenSources";

const HOME_DIR = "src/screens/home";
const HOME_ROUTER = "src/screens/CustomerHomeScreen.tsx";

function listHomeModuleFiles(mobileRoot: string, extensions: readonly string[]) {
  const homePath = path.join(mobileRoot, HOME_DIR);
  return fs
    .readdirSync(homePath)
    .filter((file) => extensions.some((extension) => file.endsWith(extension)))
    .sort()
    .map((file) => path.join(HOME_DIR, file));
}

export function readHomeRouter(mobileRoot: string) {
  return fs.readFileSync(path.join(mobileRoot, HOME_ROUTER), "utf8");
}

/** Router + all home modules (components, styles, helpers, types). */
export const readHomeSources = (mobileRoot: string) =>
  readScreenWithModules(mobileRoot, HOME_ROUTER, HOME_DIR);

export const homeModulePaths = (mobileRoot: string) => [
  HOME_ROUTER,
  ...listHomeModuleFiles(mobileRoot, [".ts", ".tsx"]),
];
