import { describe, expect, it } from "vitest";

import { guideDayPaletteReads } from "@mobile/test-support/guideDarkGuard";

/* Design-mix dark mode, account and sign-in pages: every colour follows the theme (useGuide), none read from the day palette. */
describe("design-mix dark mode · account and sign-in pages", () => {
  it("source > given Profile, Settings, Profile info, Sign-in, Invite, Age, Reset link and GoGoTrack > no day-palette reads", () => {
    expect(
      guideDayPaletteReads([
        "src/screens/guide/gototrack",
        "src/screens/guide/profile",
        "src/screens/guide/settings",
        "src/screens/guide/profileInfo",
        "src/screens/guide/signin",
        "src/screens/guide/invite",
        "src/screens/guide/age",
        "src/screens/guide/resetLink",
      ]),
    ).toEqual([]);
  });
});
