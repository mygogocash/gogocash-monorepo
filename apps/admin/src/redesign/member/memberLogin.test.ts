import { describe, expect, it } from "vitest";

import type { TrackingLinkRow } from "@/types/adminModules";

import { trackingLines, userLogLines } from "./memberLogin";

// 14/10/2026 at noon in Bangkok.
const noon = new Date("2026-10-14T05:00:00.000Z");
const none = { period: "Last 30 days", search: "" };

const LOG = [
  { action: "Login", at: "2026-09-28T03:01:00.000Z", ip: "203.0.113.24" },
  { action: "Login", at: "2026-10-14T02:05:00.000Z", ip: "203.0.113.24" },
  { action: "Login", at: "2026-10-10T06:55:00.000Z", ip: "198.51.100.7" },
  // Before the 30 days.
  { action: "Login", at: "2026-09-01T03:00:00.000Z", ip: "198.51.100.7" },
];

describe("user log (board 7A, owner, 25 Oct 2026)", () => {
  it("rows > newest first, Bangkok date and time, inside the 30 days", () => {
    const { lines, chip } = userLogLines(LOG, none, noon);
    expect(lines.map((line) => [line.date, line.time, line.ip])).toEqual([
      ["14/10/2026", "09:05", "203.0.113.24"],
      ["10/10/2026", "13:55", "198.51.100.7"],
      ["28/09/2026", "10:01", "203.0.113.24"],
    ]);
    expect(chip).toBe("3 logins, newest first");
  });

  it("search > an IP address narrows the list", () => {
    const { lines } = userLogLines(LOG, { ...none, search: "198.51" }, noon);
    expect(lines).toHaveLength(1);
  });

  it("other actions > the chip counts entries, not logins", () => {
    const { chip } = userLogLines(
      [...LOG, { action: "Logout", at: "2026-10-12T02:00:00.000Z" }],
      none,
      noon,
    );
    expect(chip).toBe("4 entries, newest first");
  });

  it("none > no lines and no chip", () => {
    expect(userLogLines(undefined, none, noon)).toEqual({
      lines: [],
      chip: "",
    });
  });
});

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
      lastClickAt: "2026-10-09T12:44:00.000Z",
      createDate: "2026-10-09T12:40:00.000Z",
      updateDate: "2026-10-09T12:44:00.000Z",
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
