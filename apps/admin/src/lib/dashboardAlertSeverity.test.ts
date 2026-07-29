import { describe, expect, it } from "vitest";

import { dashboardAlertSeverityClass } from "./dashboardAlertSeverity";
import type { DashboardAlertSeverity } from "@/types/api";

const SEVERITIES: DashboardAlertSeverity[] = ["low", "medium", "high"];

describe("dashboardAlertSeverityClass", () => {
  it.each(SEVERITIES)(
    "pairs every light surface with a dark twin for %s",
    (severity) => {
      const classes = dashboardAlertSeverityClass(severity).split(" ");

      // Each of the three properties the tile paints must carry both halves,
      // because the Action Center card is rendered on a dark page too.
      for (const family of ["bg", "text", "border"] as const) {
        expect(
          classes.some((c) => c.startsWith(`${family}-`)),
          `${severity} is missing a light ${family} token`,
        ).toBe(true);
        expect(
          classes.some((c) => c.startsWith(`dark:${family}-`)),
          `${severity} is missing a dark:${family} token`,
        ).toBe(true);
      }
    },
  );

  it("returns a distinct treatment per severity", () => {
    const rendered = SEVERITIES.map(dashboardAlertSeverityClass);
    expect(new Set(rendered).size).toBe(SEVERITIES.length);
  });

  it("never emits an empty string for a known severity", () => {
    for (const severity of SEVERITIES) {
      expect(dashboardAlertSeverityClass(severity).trim()).not.toBe("");
    }
  });
});
