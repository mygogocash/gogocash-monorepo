import { describe, expect, it } from "vitest";

import {
  buildOsGrantChecklistRows,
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
