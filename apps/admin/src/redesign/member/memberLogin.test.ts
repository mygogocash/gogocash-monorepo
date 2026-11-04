import { describe, expect, it } from "vitest";

import type { TrackingLinkRow } from "@/types/adminModules";

import { trackingLines } from "./memberLogin";

// Clock times in the viewer's zone: the page shows local time (format.ts), so
// these read the same on a Bangkok laptop and on UTC CI.
const at = (y: number, m: number, d: number, h: number, min: number) =>
  new Date(y, m - 1, d, h, min).toISOString();

describe("tracking links", () => {
  it("rows > the partner pill over the shop, clicks, the link and both dates", () => {
    const row: TrackingLinkRow = {
      id: "t1",
      userId: "u1",
      email: "s@example.com",
      source: "involve_xtra_click",
      offerId: 7,
      offerName: "Lazada",
      deeplink: "https://invl.me/cl000002",
      clicks: 2,
      lastClickAt: at(2026, 10, 9, 19, 44),
      createDate: at(2026, 10, 9, 19, 40),
      updateDate: at(2026, 10, 9, 19, 44),
    };
    expect(trackingLines([row])).toEqual([
      {
        id: "t1",
        source: "Involve Xtra (tap)",
        shop: "Lazada",
        clicks: "2",
        link: "https://invl.me/cl000002",
        created: { date: "09/10/2026", time: "19:40" },
        updated: { date: "09/10/2026", time: "19:44" },
      },
    ]);
  });
});
