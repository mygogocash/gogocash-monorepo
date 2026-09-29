import fs from "node:fs";
import path from "node:path";

const SHOP_DETAIL_DIR = "src/screens/customerShopDetail";
const SHOP_DETAIL_SCREEN = "src/screens/CustomerShopDetailScreen.tsx";

function listShopDetailModuleFiles(mobileRoot: string) {
  return fs
    .readdirSync(path.join(mobileRoot, SHOP_DETAIL_DIR))
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
    .sort()
    .map((file) => path.join(SHOP_DETAIL_DIR, file));
}

/**
 * The shop detail screen plus every module split out of it (sections, styles,
 * view-model), joined so source-scanning tests keep reading one surface.
 */
export function readCustomerShopDetailSources(mobileRoot: string) {
  return [SHOP_DETAIL_SCREEN, ...listShopDetailModuleFiles(mobileRoot)]
    .map((file) => fs.readFileSync(path.join(mobileRoot, file), "utf8"))
    .join("\n");
}
