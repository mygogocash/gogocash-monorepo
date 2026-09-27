import { describe, expect, it } from "vitest";

import type { FlashSaleAdminCampaign } from "@gogocash/contracts";
import {
  draftFromCampaign,
  emptyFlashSaleDraft,
  flashSaleAdminStatus,
  flashSaleDraftProblems,
  flashSaleDraftToInput,
  flashSaleMarketClock,
  formatFlashSaleCountdown,
  formatMarketDateTime,
  isoInstantToWallClock,
  sortFlashSaleCampaigns,
  wallClockToIsoInstant,
  type FlashSaleDraft,
} from "./flashSaleEditorModel";

const BANGKOK = flashSaleMarketClock("TH");

function campaign(
  patch: Partial<FlashSaleAdminCampaign> = {},
): FlashSaleAdminCampaign {
  return {
    id: "fs-1",
    market: "TH",
    title: "Payday flash",
    subtitle: null,
    startsAt: "2026-09-28T03:00:00.000Z",
    endsAt: "2026-09-28T15:00:00.000Z",
    enabled: true,
    items: [{ kind: "coupon", refId: "c1" }],
    createdAt: "2026-09-27T01:00:00.000Z",
    updatedAt: "2026-09-27T01:00:00.000Z",
    ...patch,
  };
}

function draft(patch: Partial<FlashSaleDraft> = {}): FlashSaleDraft {
  return {
    title: "Payday flash",
    subtitle: "",
    startDate: "2026-09-28",
    startTime: "10:00",
    endDate: "2026-09-28",
    endTime: "22:00",
    enabled: true,
    items: [{ kind: "coupon", refId: "c1", label: "Shopee 10% off" }],
    ...patch,
  };
}

describe("flashSaleMarketClock", () => {
  it("labels each market with its IANA zone and fixed UTC offset", () => {
    expect(BANGKOK).toEqual({
      market: "TH",
      timezone: "Asia/Bangkok",
      offsetMinutes: 420,
      label: "Asia/Bangkok (UTC+7)",
    });
    expect(flashSaleMarketClock("PH").label).toBe("Asia/Manila (UTC+8)");
    expect(flashSaleMarketClock("MM")).toMatchObject({
      offsetMinutes: 390,
      label: "Asia/Yangon (UTC+6:30)",
    });
  });
});

describe("wall clock <-> ISO instant", () => {
  it("writes the market offset explicitly so no parser can fall back to a host timezone", () => {
    expect(wallClockToIsoInstant("2026-09-28", "10:00", 420)).toBe(
      "2026-09-28T10:00:00+07:00",
    );
    expect(wallClockToIsoInstant("2026-09-28", "10:00", 390)).toBe(
      "2026-09-28T10:00:00+06:30",
    );
  });

  it("rejects impossible or partial input", () => {
    expect(wallClockToIsoInstant("2026-02-30", "10:00", 420)).toBeNull();
    expect(wallClockToIsoInstant("2026-09-28", "24:00", 420)).toBeNull();
    expect(wallClockToIsoInstant("2026-09-28", "10:", 420)).toBeNull();
    expect(wallClockToIsoInstant("", "10:00", 420)).toBeNull();
  });

  it("reads an instant back as the market's wall clock, across midnight", () => {
    expect(isoInstantToWallClock("2026-09-28T03:00:00Z", 420)).toEqual({
      date: "2026-09-28",
      time: "10:00",
    });
    expect(isoInstantToWallClock("2026-09-27T17:30:00Z", 420)).toEqual({
      date: "2026-09-28",
      time: "00:30",
    });
    expect(isoInstantToWallClock("not a date", 420)).toBeNull();
  });

  it("formats a stored instant for the list in the market zone", () => {
    expect(formatMarketDateTime("2026-09-28T03:00:00Z", BANGKOK)).toBe(
      "2026-09-28 10:00",
    );
    expect(formatMarketDateTime("garbage", BANGKOK)).toBe("Invalid time");
  });
});

describe("flashSaleAdminStatus", () => {
  const start = Date.parse("2026-09-28T03:00:00.000Z");
  const end = Date.parse("2026-09-28T15:00:00.000Z");

  it("is live from the start instant (inclusive) until the end instant (exclusive)", () => {
    expect(flashSaleAdminStatus(campaign(), start - 1)).toBe("scheduled");
    expect(flashSaleAdminStatus(campaign(), start)).toBe("live");
    expect(flashSaleAdminStatus(campaign(), end - 1)).toBe("live");
    expect(flashSaleAdminStatus(campaign(), end)).toBe("ended");
  });

  it("reports a switched-off campaign as disabled whatever the clock says", () => {
    expect(flashSaleAdminStatus(campaign({ enabled: false }), start)).toBe(
      "disabled",
    );
  });

  it("sorts live first, then scheduled soonest-first, then the rest newest-first", () => {
    const now = start + 1;
    const sorted = sortFlashSaleCampaigns(
      [
        campaign({
          id: "ended",
          startsAt: "2026-09-20T03:00:00Z",
          endsAt: "2026-09-20T05:00:00Z",
        }),
        campaign({
          id: "later",
          startsAt: "2026-10-05T03:00:00Z",
          endsAt: "2026-10-05T05:00:00Z",
        }),
        campaign({
          id: "soon",
          startsAt: "2026-09-29T03:00:00Z",
          endsAt: "2026-09-29T05:00:00Z",
        }),
        campaign({ id: "live" }),
      ],
      now,
    );
    expect(sorted.map((c) => c.id)).toEqual(["live", "soon", "later", "ended"]);
  });
});

describe("flashSaleDraftProblems", () => {
  it("accepts a complete draft", () => {
    expect(flashSaleDraftProblems(draft(), BANGKOK)).toEqual([]);
  });

  it("names every rule the draft breaks, using the shared contract limits", () => {
    expect(flashSaleDraftProblems(draft({ title: "  " }), BANGKOK)).toContain(
      "Enter a title.",
    );
    expect(
      flashSaleDraftProblems(draft({ title: "x".repeat(41) }), BANGKOK),
    ).toContain("Title must be 40 characters or fewer (now 41).");
    expect(
      flashSaleDraftProblems(draft({ subtitle: "y".repeat(61) }), BANGKOK),
    ).toContain("Promise line must be 60 characters or fewer (now 61).");
    expect(
      flashSaleDraftProblems(draft({ endTime: "10:30" }), BANGKOK),
    ).toContain("The window must be at least 1 hour.");
    expect(
      flashSaleDraftProblems(
        draft({ endDate: "2026-09-30", endTime: "10:01" }),
        BANGKOK,
      ),
    ).toContain("The window can be at most 48 hours.");
    expect(flashSaleDraftProblems(draft({ items: [] }), BANGKOK)).toContain(
      "Add at least 1 item.",
    );
    expect(
      flashSaleDraftProblems(
        draft({
          items: Array.from({ length: 13 }, (_, i) => ({
            kind: "offer" as const,
            refId: `o${i}`,
          })),
        }),
        BANGKOK,
      ),
    ).toContain("A flash sale can hold at most 12 items.");
    expect(flashSaleDraftProblems(draft({ startTime: "" }), BANGKOK)).toContain(
      "Enter a start date and time.",
    );
  });
});

describe("flashSaleDraftToInput", () => {
  it("builds the exact wire body: trimmed copy, offset instants, refs without labels", () => {
    expect(
      flashSaleDraftToInput(
        draft({ title: "  Payday flash ", subtitle: "  " }),
        "TH",
        BANGKOK,
      ),
    ).toEqual({
      market: "TH",
      title: "Payday flash",
      subtitle: null,
      startsAt: "2026-09-28T10:00:00+07:00",
      endsAt: "2026-09-28T22:00:00+07:00",
      enabled: true,
      items: [{ kind: "coupon", refId: "c1" }],
    });
  });

  it("returns null for a draft that breaks a rule, so nothing invalid is ever sent", () => {
    expect(
      flashSaleDraftToInput(draft({ items: [] }), "TH", BANGKOK),
    ).toBeNull();
  });
});

describe("draftFromCampaign / emptyFlashSaleDraft", () => {
  it("round-trips a saved campaign into market wall-clock fields", () => {
    const loaded = draftFromCampaign(
      campaign({ subtitle: "Today only" }),
      BANGKOK,
    );
    expect(loaded).toEqual({
      title: "Payday flash",
      subtitle: "Today only",
      startDate: "2026-09-28",
      startTime: "10:00",
      endDate: "2026-09-28",
      endTime: "22:00",
      enabled: true,
      items: [{ kind: "coupon", refId: "c1" }],
    });
    expect(flashSaleDraftToInput(loaded, "TH", BANGKOK)).toMatchObject({
      startsAt: "2026-09-28T10:00:00+07:00",
      endsAt: "2026-09-28T22:00:00+07:00",
    });
  });

  it("starts a new campaign empty — no invented times or items", () => {
    expect(emptyFlashSaleDraft()).toEqual({
      title: "",
      subtitle: "",
      startDate: "",
      startTime: "",
      endDate: "",
      endTime: "",
      enabled: true,
      items: [],
    });
  });
});

describe("formatFlashSaleCountdown", () => {
  it("renders HH:MM:SS like the app chip, with hours past 24 for long windows", () => {
    expect(formatFlashSaleCountdown(0)).toBe("00:00:00");
    expect(formatFlashSaleCountdown(-5_000)).toBe("00:00:00");
    expect(formatFlashSaleCountdown((1 * 3600 + 22 * 60 + 18) * 1000)).toBe(
      "01:22:18",
    );
    expect(formatFlashSaleCountdown(48 * 3600 * 1000 - 1)).toBe("47:59:59");
  });
});
