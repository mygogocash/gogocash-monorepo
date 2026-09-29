import fs from "node:fs";
import path from "node:path";

const AUTH_DIR = "src/screens/customerAuth";
const AUTH_SCREEN = "src/screens/CustomerAuthScreen.tsx";

function listAuthModuleFiles(mobileRoot: string) {
  return fs
    .readdirSync(path.join(mobileRoot, AUTH_DIR))
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
    .sort()
    .map((file) => path.join(AUTH_DIR, file));
}

/**
 * CustomerAuthScreen plus every module split out of it (sections, styles,
 * helpers), for source contracts that care what the sign-in surface renders
 * rather than which file holds it. Auth logic stays in the screen itself.
 */
export function readCustomerAuthSources(mobileRoot: string) {
  return [AUTH_SCREEN, ...listAuthModuleFiles(mobileRoot)]
    .map((file) => fs.readFileSync(path.join(mobileRoot, file), "utf8"))
    .join("\n");
}
