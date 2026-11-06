/**
 * Drawn-state fixtures for Modal pop-ups (#4243): 1A–1E.
 */

import type { AppOpenPopup } from "@gogocash/contracts";

/** Fixed "now" so status words stay stable in tests. */
export const POPUPS_FIXTURE_NOW = new Date("2026-10-27T12:00:00.000Z");

export const FIXTURE_POPUPS_1A: AppOpenPopup[] = [
  {
    id: "popup-1",
    order: 1,
    imageDesktop: "https://cdn.example/popup-1-desk.png",
    imageMobile: "https://cdn.example/popup-1-mob.png",
    link: "https://www.bananastore.com/th",
    duration: "5",
    startDate: "2026-10-01",
    endForever: false,
    endDate: "2026-12-31",
    enabled: true,
    platforms: ["web", "ios", "android"],
  },
  {
    id: "popup-2",
    order: 2,
    imageDesktop: "https://cdn.example/popup-2-desk.png",
    imageMobile: "https://cdn.example/popup-2-mob.png",
    link: "https://gogocash.co/quest",
    duration: "3",
    startDate: "2026-11-01",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
  },
  {
    id: "popup-3",
    order: 3,
    imageDesktop: "",
    imageMobile: "",
    link: "https://example.com/needs-art",
    duration: "until_close",
    startDate: "2026-10-01",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
  },
];
