import { describe, expect, it } from "vitest";

import {
  buildOsGrantChecklistRows,
  osGrantRowAction,
  osGrantRowCanOpenSettings,
} from "@mobile/consent/osGrantChecklist";

describe("buildOsGrantChecklistRows (#2652)", () => {
  it("builds notifications + media + usage + tracking with correct Settings surfaces", () => {
    const rows = buildOsGrantChecklistRows({
      platformOS: "android",
      notifications: "denied",
      media: "granted",
      usageAccess: "denied",
      tracking: null,
    });
    expect(rows).toEqual([
      {
        id: "notifications",
        status: "denied",
        settingsSurface: "notifications",
      },
      {
        id: "media",
        status: "granted",
        settingsSurface: "app",
      },
      {
        id: "usage_access",
        status: "denied",
        settingsSurface: "usage_access",
      },
    ]);
  });

  it("hides Usage Access Settings CTA on store-stripped supported-builds copy", () => {
    const [row] = buildOsGrantChecklistRows({
      platformOS: "android",
      usageAccess: "supported_builds",
    });
    expect(row.settingsSurface).toBe("none");
    expect(osGrantRowCanOpenSettings(row)).toBe(false);
  });

  it("shows ATT only when provided, marks Watch hint, and uses app Settings on iOS", () => {
    const rows = buildOsGrantChecklistRows({
      platformOS: "ios",
      tracking: "denied",
    });
    expect(rows).toEqual([
      {
        id: "tracking",
        status: "denied",
        settingsSurface: "app",
        showTrackingHint: true,
      },
    ]);
    expect(osGrantRowCanOpenSettings(rows[0])).toBe(true);
  });

  it("never offers Open Settings for undetermined (status-only; no ask)", () => {
    const rows = buildOsGrantChecklistRows({
      platformOS: "ios",
      notifications: "undetermined",
      media: "undetermined",
    });
    for (const row of rows) {
      expect(osGrantRowCanOpenSettings(row)).toBe(false);
    }
  });

  it("disables Settings surfaces on web", () => {
    const rows = buildOsGrantChecklistRows({
      platformOS: "web",
      notifications: "denied",
      media: "denied",
    });
    expect(rows.every((row) => row.settingsSurface === "none")).toBe(true);
    expect(rows.every((row) => !osGrantRowCanOpenSettings(row))).toBe(true);
  });
});

describe("osGrantRowAction (design-guide Settings, owner 2026-10-18)", () => {
  const ios = (status: "granted" | "denied" | "undetermined" | "unavailable") =>
    buildOsGrantChecklistRows({ platformOS: "ios", notifications: status, media: status, tracking: status });

  it("given not asked yet on a phone > then every row asks", () => {
    expect(ios("undetermined").map(osGrantRowAction)).toEqual(["ask", "ask", "ask"]);
  });

  it("given allowed or turned off > then every row opens the phone's settings", () => {
    expect(ios("granted").map(osGrantRowAction)).toEqual(["openSettings", "openSettings", "openSettings"]);
    expect(ios("denied").map(osGrantRowAction)).toEqual(["openSettings", "openSettings", "openSettings"]);
  });

  it("given a grant this build cannot use > then the row stays still", () => {
    expect(ios("unavailable").map(osGrantRowAction)).toEqual(["none", "none", "none"]);
  });

  it("given the web or a store-stripped Usage access row > then nothing to do", () => {
    const web = buildOsGrantChecklistRows({ platformOS: "web", notifications: "undetermined" });
    expect(web.map(osGrantRowAction)).toEqual(["none"]);
    const play = buildOsGrantChecklistRows({ platformOS: "android", usageAccess: "supported_builds" });
    expect(play.map(osGrantRowAction)).toEqual(["none"]);
  });

  it("given today's checklist card > then it still only opens settings from a turned-off row", () => {
    expect(ios("granted").some(osGrantRowCanOpenSettings)).toBe(false);
    expect(ios("undetermined").some(osGrantRowCanOpenSettings)).toBe(false);
  });
});

