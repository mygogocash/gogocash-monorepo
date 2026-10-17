import { describe, expect, it } from "vitest";

import type { FloatingWidgetAdmin } from "@gogocash/contracts";
import {
  emptyFloatingWidgetFormItem,
  floatingWidgetFormItemProblem,
  floatingWidgetFormItemStatus,
  floatingWidgetFormItemToInput,
  floatingWidgetToFormItem,
  isoToMarketWallTime,
  marketUtcOffset,
  marketWallTimeToIso,
  type FloatingWidgetFormItem,
} from "./floatingWidgetForm";

const BANGKOK = "Asia/Bangkok";
const MANILA = "Asia/Manila";
const YANGON = "Asia/Yangon";

function item(
  patch: Partial<FloatingWidgetFormItem> = {},
): FloatingWidgetFormItem {
  return {
    ...emptyFloatingWidgetFormItem("k1"),
    label: "Daily rewards",
    imageStaticUrl: "https://media.gogocash.co/floating-widget/a.png",
    appKey: "quest",
    startsAt: "2026-10-01T09:00",
    endsAt: "2026-10-08T09:00",
    ...patch,
  };
}

function admin(patch: Partial<FloatingWidgetAdmin> = {}): FloatingWidgetAdmin {
  return {
    widgetId: "fw_1",
    enabled: true,
    priority: 40,
    label: "Shop Lazada",
    imageStaticUrl: "https://media.gogocash.co/floating-widget/a.png",
    imageAnimatedUrl: "https://media.gogocash.co/floating-widget/a.gif",
    motion: "wiggle",
    link: { kind: "app", destination: "shop:6512ab" },
    startsAt: "2026-10-01T02:00:00.000Z",
    endsAt: "2026-10-08T02:00:00.000Z",
    ...patch,
  };
}

describe("marketUtcOffset > given a market timezone > then renders its fixed offset", () => {
  it("formats whole and half-hour offsets", () => {
    expect(marketUtcOffset(BANGKOK)).toBe("+07:00");
    expect(marketUtcOffset(MANILA)).toBe("+08:00");
    expect(marketUtcOffset(YANGON)).toBe("+06:30");
  });
});

describe("marketWallTimeToIso > given a market wall time > then sends an explicit-offset instant", () => {
  it("appends the market offset instead of the browser's", () => {
    expect(marketWallTimeToIso("2026-10-01T09:00", BANGKOK)).toBe(
      "2026-10-01T09:00:00+07:00",
    );
    expect(marketWallTimeToIso("2026-10-01T09:00", MANILA)).toBe(
      "2026-10-01T09:00:00+08:00",
    );
    expect(marketWallTimeToIso("2026-10-01T09:00", YANGON)).toBe(
      "2026-10-01T09:00:00+06:30",
    );
  });

  it("given an empty, partial or impossible value > then returns null", () => {
    expect(marketWallTimeToIso("", BANGKOK)).toBeNull();
    expect(marketWallTimeToIso("2026-10-01", BANGKOK)).toBeNull();
    expect(marketWallTimeToIso("2026-02-30T09:00", BANGKOK)).toBeNull();
    expect(marketWallTimeToIso("2026-10-01T24:00", BANGKOK)).toBeNull();
  });
});

describe("isoToMarketWallTime > given a stored instant > then shows it in the market's clock", () => {
  it("converts a Z instant to the market wall time", () => {
    expect(isoToMarketWallTime("2026-10-01T02:00:00.000Z", BANGKOK)).toBe(
      "2026-10-01T09:00",
    );
    expect(isoToMarketWallTime("2026-10-01T02:00:00.000Z", MANILA)).toBe(
      "2026-10-01T10:00",
    );
  });

  it("rolls the day over at the market's midnight, not UTC's", () => {
    expect(isoToMarketWallTime("2026-12-31T16:59:00Z", BANGKOK)).toBe(
      "2026-12-31T23:59",
    );
    expect(isoToMarketWallTime("2026-12-31T17:00:00Z", BANGKOK)).toBe(
      "2027-01-01T00:00",
    );
  });

  it("round-trips through marketWallTimeToIso", () => {
    const iso = marketWallTimeToIso("2026-10-01T09:05", YANGON) as string;
    expect(isoToMarketWallTime(iso, YANGON)).toBe("2026-10-01T09:05");
  });

  it("given an unparseable value > then returns an empty wall time", () => {
    expect(isoToMarketWallTime("not a date", BANGKOK)).toBe("");
    expect(isoToMarketWallTime("2026-10-01T09:00", BANGKOK)).toBe("");
  });
});

describe("floatingWidgetToFormItem > given a saved widget > then the form edits it and saves it back unchanged", () => {
  it("splits a parameterised app destination into key and id", () => {
    const form = floatingWidgetToFormItem(admin(), BANGKOK);

    expect(form).toMatchObject({
      key: "fw_1",
      widgetId: "fw_1",
      priority: "40",
      linkKind: "app",
      appKey: "shop",
      appId: "6512ab",
      startsAt: "2026-10-01T09:00",
      endsAt: "2026-10-08T09:00",
      motion: "wiggle",
    });
  });

  it("round-trips to the same wire input (instants compared by value)", () => {
    const back = floatingWidgetFormItemToInput(
      floatingWidgetToFormItem(admin(), BANGKOK),
      BANGKOK,
    );

    expect(back).toEqual({
      widgetId: "fw_1",
      enabled: true,
      priority: 40,
      label: "Shop Lazada",
      imageStaticUrl: "https://media.gogocash.co/floating-widget/a.png",
      imageAnimatedUrl: "https://media.gogocash.co/floating-widget/a.gif",
      motion: "wiggle",
      link: { kind: "app", destination: "shop:6512ab" },
      startsAt: "2026-10-01T09:00:00+07:00",
      endsAt: "2026-10-08T09:00:00+07:00",
    });
  });

  it("keeps an external url as typed", () => {
    const form = floatingWidgetToFormItem(
      admin({ link: { kind: "external", url: "https://promo.example.com/x" } }),
      BANGKOK,
    );
    expect(form).toMatchObject({
      linkKind: "external",
      externalUrl: "https://promo.example.com/x",
      appKey: "",
      appId: "",
    });
  });
});

describe("floatingWidgetFormItemToInput > given a draft > then builds the contract input", () => {
  it("omits widgetId for a widget that was never saved and sends null for no animation", () => {
    const input = floatingWidgetFormItemToInput(item(), BANGKOK);

    expect(input).not.toHaveProperty("widgetId");
    expect(input.imageAnimatedUrl).toBeNull();
    expect(input.link).toEqual({ kind: "app", destination: "quest" });
    expect(input.priority).toBe(0);
  });

  it("trims the label, the id and the url", () => {
    expect(
      floatingWidgetFormItemToInput(
        item({ label: "  Hi  ", appKey: "shop", appId: " abc " }),
        BANGKOK,
      ),
    ).toMatchObject({
      label: "Hi",
      link: { kind: "app", destination: "shop:abc" },
    });
    expect(
      floatingWidgetFormItemToInput(
        item({ linkKind: "external", externalUrl: " https://a.co/x " }),
        BANGKOK,
      ).link,
    ).toEqual({ kind: "external", url: "https://a.co/x" });
  });

  it("never turns a blank priority into 0", () => {
    const input = floatingWidgetFormItemToInput(
      item({ priority: " " }),
      BANGKOK,
    );
    expect(Number.isNaN(input.priority)).toBe(true);
  });
});

describe("floatingWidgetFormItemProblem > given a draft > then names what blocks the save", () => {
  it("returns null for a complete draft", () => {
    expect(floatingWidgetFormItemProblem(item(), BANGKOK)).toBeNull();
  });

  it.each([
    [{ label: "" }, /label/i],
    [{ label: "x".repeat(41) }, /label/i],
    [{ priority: "101" }, /priority/i],
    [{ priority: "2.5" }, /priority/i],
    [{ imageStaticUrl: "" }, /static/i],
    [{ appKey: "" }, /destination/i],
    [{ appKey: "shop", appId: "" }, /destination/i],
    [{ linkKind: "external" as const, externalUrl: "http://a.co" }, /https/i],
    [{ endsAt: "" }, /start and an end/i],
    [{ endsAt: "2026-10-01T09:00" }, /start and an end/i],
  ])("given %o > then explains it", (patch, message) => {
    expect(floatingWidgetFormItemProblem(item(patch), BANGKOK)).toMatch(
      message,
    );
  });
});

describe("floatingWidgetFormItemStatus > given a draft and the clock > then says whether members can see it", () => {
  const at = (iso: string) => Date.parse(iso);

  it("is Active inside the window, Scheduled before it and Ended at its end", () => {
    // 2026-10-01T09:00+07:00 is 02:00Z.
    expect(
      floatingWidgetFormItemStatus(item(), BANGKOK, at("2026-10-01T01:59Z")),
    ).toBe("Scheduled");
    expect(
      floatingWidgetFormItemStatus(item(), BANGKOK, at("2026-10-01T02:00Z")),
    ).toBe("Active");
    expect(
      floatingWidgetFormItemStatus(item(), BANGKOK, at("2026-10-08T02:00Z")),
    ).toBe("Ended");
  });

  it("is Disabled when switched off, whatever the window", () => {
    expect(
      floatingWidgetFormItemStatus(
        item({ enabled: false }),
        BANGKOK,
        at("2026-10-02T00:00Z"),
      ),
    ).toBe("Disabled");
  });

  it("needs an image before anything else, and is Incomplete without a valid window", () => {
    expect(
      floatingWidgetFormItemStatus(
        item({ imageStaticUrl: "" }),
        BANGKOK,
        at("2026-10-02T00:00Z"),
      ),
    ).toBe("Needs image");
    expect(
      floatingWidgetFormItemStatus(
        item({ endsAt: "" }),
        BANGKOK,
        at("2026-10-02T00:00Z"),
      ),
    ).toBe("Incomplete");
  });
});
