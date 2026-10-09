import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

/**
 * Mobile web puts the team's bar inside a category page's scroll area, where
 * react-native-web's ScrollView (transform: translateZ(0)) turns position: fixed
 * into "scrolls with the list". The glass bar is drawn to stay on screen, so the
 * design mix renders it outside the scroll area, as on iPhone.
 */
describe("design guide bottom bar > category page on mobile web", () => {
  it("placement > given the guide bar is on > then the page renders it outside its scroll area", () => {
    expect(read("src/screens/CustomerCategoryDetailScreen.tsx")).toMatch(
      /const webBottomNavInScroll =\s*showBottomNav && Platform\.OS === "web" && !isDesignMixOn\("guideDock"\);/,
    );
  });
});
