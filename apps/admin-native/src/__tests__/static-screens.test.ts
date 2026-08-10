import { describe, expect, it } from "vitest";

import {
  GOGOPASS_SECTIONS,
  SUPPORT_SECTIONS,
} from "@admin/content/staticScreens";

describe("static screen content", () => {
  it("every section has a non-empty body", () => {
    for (const sections of [GOGOPASS_SECTIONS, SUPPORT_SECTIONS]) {
      expect(sections.length).toBeGreaterThan(0);
      for (const section of sections) {
        expect(section.body.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("support explains the flag-off sign-in failure by its real message", () => {
    // The operator sees "Native admin sign-in is not enabled on this server."
    // from useAdminSession; support copy must use matching words or it is
    // useless at the moment it is needed.
    const joined = SUPPORT_SECTIONS.map((s) => s.body).join(" ");
    expect(joined).toMatch(/native sign-in is not enabled/i);
    expect(joined).toMatch(/native-session switch/i);
    expect(joined).toMatch(/session generation/i);
  });

  it("states the app is read-only so nobody hunts for a missing action", () => {
    const joined = SUPPORT_SECTIONS.map((s) => s.body).join(" ");
    expect(joined).toMatch(/read-only/i);
  });

  it("gogopass points at the web panel rather than dead-ending", () => {
    const joined = GOGOPASS_SECTIONS.map((s) => s.body).join(" ");
    expect(joined).toContain("admin.gogocash.co");
  });
});
