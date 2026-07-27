import { describe, expect, it } from "vitest";
import type { AppOpenPopup } from "@gogocash/contracts";

import {
  resolveAppOpenPopupUiStatus,
  summarizeAppOpenPopupStatuses,
} from "./appOpenPopupUiStatus";

function popup(patch: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "p1",
    order: 1,
    imageDesktop: "https://cdn.gogocash.co/a.webp",
    imageMobile: "https://cdn.gogocash.co/b.webp",
    link: "",
    duration: "5",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    ...patch,
  };
}

const NOW = new Date("2026-07-26T16:00:00.000Z");

describe("resolveAppOpenPopupUiStatus", () => {
  it("given enabled without artwork > then Needs image", () => {
    const { status } = resolveAppOpenPopupUiStatus(
      popup({ imageDesktop: "", imageMobile: "" }),
      NOW,
    );
    expect(status).toBe("Needs image");
  });

  it("given artwork in window > then Active", () => {
    expect(resolveAppOpenPopupUiStatus(popup(), NOW).status).toBe("Active");
  });
});

describe("summarizeAppOpenPopupStatuses", () => {
  it("given a mixed set > then counts active, needs image, and scheduled", () => {
    const summary = summarizeAppOpenPopupStatuses(
      [
        popup({ id: "a" }),
        popup({ id: "b", imageDesktop: "", imageMobile: "" }),
        popup({ id: "c", startDate: "2099-01-01" }),
      ],
      NOW,
    );
    expect(summary).toEqual({ active: 1, needsImage: 1, scheduled: 1 });
  });
});
