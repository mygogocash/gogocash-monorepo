import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/**
 * Prod 4 Sep 2026: guest GET /quest/leaderboard hit Expo app/quest/[questId]
 * with questId="leaderboard", then GET /point/quest-leaderboard/leaderboard
 * returned 400 Invalid quest id.
 *
 * /quest/history already has a static file so it never becomes a quest id.
 * The leaderboard path must do the same, and the Quest tab must pass the live
 * quest's Mongo id rather than leaving the screen unaddressed.
 */
describe("Quest leaderboard route resolution", () => {
  it("given /quest/leaderboard > then a static route owns it instead of [questId]", () => {
    const route = readMobileFile("app/quest/leaderboard.tsx");
    expect(route).toContain("CustomerQuestScreen");
    expect(route).not.toMatch(/questId=\{["']leaderboard["']\}/);
    expect(route).not.toContain('questId="leaderboard"');
  });

  it("given the dynamic quest page > then a reserved path segment is not forwarded as a quest id", () => {
    const route = readMobileFile("app/quest/[questId].tsx");
    expect(route).toContain("namedCustomerQuestId");
  });

  it("given one live quest > then the Quest tab opens that quest by id", () => {
    const tab = readMobileFile("app/(tabs)/quest.tsx");
    expect(tab).toContain("questId={view.questId}");
  });
});
