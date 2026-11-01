import { describe, expect, it } from "vitest";

import { FIXTURE_ROWS } from "./livenessFixtures";
import {
  hopLandingWords,
  membersVisibility,
  primaryRowAction,
  sortProblemsFirst,
  sourceLabel,
} from "./livenessModel";

describe("livenessModel (#4230)", () => {
  it("names the four board landings", () => {
    expect(hopLandingWords("merchant")).toBe("Lands on the shop");
    expect(hopLandingWords("paused_interstitial")).toBe(
      "Stops at a paused page",
    );
    expect(hopLandingWords("identity_remap")).toBe("Partner moved the link");
    expect(hopLandingWords("never_probed")).toBe("Not tested yet");
  });

  it("labels every partner source", () => {
    expect(sourceLabel("involve")).toBe("Involve");
    expect(sourceLabel("accesstrade")).toBe("AccessTrade");
    expect(sourceLabel("optimise")).toBe("Optimise");
    expect(sourceLabel("impact")).toBe("Impact");
  });

  it("sorts problems first", () => {
    const sorted = sortProblemsFirst(FIXTURE_ROWS);
    expect(sorted.map((row) => row.hop_class)).toEqual([
      "paused_interstitial",
      "paused_interstitial",
      "identity_remap",
      "never_probed",
      "merchant",
      "merchant",
    ]);
  });

  it("picks Re-link or Show again from server flags", () => {
    const remap = FIXTURE_ROWS.find((row) => row.can_relink)!;
    expect(primaryRowAction(remap)).toEqual({
      kind: "relink",
      label: "Re-link",
    });
    const show = FIXTURE_ROWS.find((row) => row.can_unhide)!;
    expect(primaryRowAction(show)).toEqual({
      kind: "show_again",
      label: "Show again",
    });
  });

  it("maps availability to Shown or Hidden", () => {
    expect(membersVisibility("available").label).toBe("Shown");
    expect(membersVisibility("unavailable").label).toBe("Hidden");
  });
});
