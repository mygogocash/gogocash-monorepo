/**
 * Drawn-state fixtures for Search (#4222): 1A–1F.
 */

import type { SearchRule } from "@/types/adminModules";

export const FIXTURE_RULES_1A: SearchRule[] = [
  {
    id: "sr-pin-1",
    offer_id: "offer-banana",
    offer_name: "Banana Store",
    treatment: "pinned",
    keywords: ["banana", "กล้วย"],
    is_active: true,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  },
  {
    id: "sr-boost-1",
    offer_id: "offer-gadget",
    offer_name: "GadgetHub CPS",
    treatment: "boost",
    keywords: ["gadget", "tech"],
    weight: 7,
    is_active: true,
    createdAt: "2026-10-02T00:00:00.000Z",
    updatedAt: "2026-10-02T00:00:00.000Z",
  },
  {
    id: "sr-block-1",
    offer_id: "offer-spam",
    offer_name: "Spam Shop",
    treatment: "blocked",
    keywords: ["spam", "fake"],
    is_active: true,
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
  },
  {
    id: "sr-off-1",
    offer_id: "offer-quiet",
    offer_name: "Quiet Brand",
    treatment: "boost",
    keywords: ["quiet"],
    weight: 3,
    is_active: false,
    createdAt: "2026-10-04T00:00:00.000Z",
    updatedAt: "2026-10-04T00:00:00.000Z",
  },
];
