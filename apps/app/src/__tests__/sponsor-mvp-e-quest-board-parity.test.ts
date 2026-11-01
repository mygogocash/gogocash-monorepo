import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (p: string) => fs.readFileSync(path.join(mobileRoot, p), "utf8");

describe("Sponsor MVP-E Quest board wiring (#2465)", () => {
  it("Quest board mounts SponsoredMissionsSection behind the fail-closed flag", () => {
    const quest = read("src/screens/CustomerQuestScreen.tsx");
    expect(quest).toContain("SponsoredMissionsSection");
    expect(quest).not.toMatch(/destination_url/);
  });

  it("SponsoredMissionCard routes taps through /go/{code} with Sponsored badge copy", () => {
    const card = read("src/components/SponsoredMissionCard.tsx");
    expect(card).toContain('tc("Sponsored")');
    expect(card).toContain("`/go/${encodeURIComponent(mission.link_code)}`");
    expect(card).toContain("sponsored_quest");
    expect(card).not.toContain("continued_without_cashback");
    expect(card).not.toContain("destination_url");
  });

  it("SponsorGoScreen recovers from mint fail without opening a raw merchant URL", () => {
    const screen = read("src/screens/CustomerSponsorGoScreen.tsx");
    const opening = read("src/screens/guide/gototrack/GoGoTrackOpeningGuide.tsx");
    const openingCopy = read("src/screens/guide/gototrack/gototrackOpeningCopy.ts");
    // Drawing A (#3671): retry lives on the shared opening frame; hand-off is unchanged.
    expect(screen).toContain("GoGoTrackOpeningGuide");
    expect(openingCopy).toContain('"Try again"');
    expect(opening).toContain("onRetry");
    expect(screen).toContain("trackAffiliateLinkFailed");
    expect(screen).toContain("sponsored_quest_login_then_mint");
    expect(screen).not.toContain("continued_without_cashback");
  });

  it("section is gated by isSponsorMvpEEnabled", () => {
    const section = read("src/components/SponsoredMissionsSection.tsx");
    expect(section).toContain("isSponsorMvpEEnabled");
  });
});
