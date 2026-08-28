import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  getCompareKit,
  type CompareKitRowKind,
} from "@mobile/screens/compare/kitCatalog";
import {
  COMPARE_KIT_SHARE_UNLOCK_CLICKS,
  compareKitShareTemplate,
  getCompareWinnerClickCount,
  isCompareKitShareUnlocked,
  recordCompareWinnerClick,
  resetCompareWinnerClicks,
} from "@mobile/screens/compare/kitShare";
import {
  COMPARE_REMINDER_SHOP_MS,
  COMPARE_REMINDER_TRAVEL_MS,
  REMINDER_KIND_BY_ROW,
  compareReminderWindowMs,
  defaultReminderKindForKit,
  rememberCompareKitReminder,
  reminderKindForRow,
  resetCompareKitReminders,
  scheduleCompareKitReminder,
  scheduledCompareKitSlugs,
} from "@mobile/screens/compare/kitReminder";
import { applyCompareAccountScopeChange } from "@mobile/screens/compare/compareSessionReset";
import { compareCopy } from "@mobile/screens/compareCopy";

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

afterEach(() => {
  resetCompareWinnerClicks();
  resetCompareKitReminders();
});

describe("Compare kit LINE share unlock (#2122 rank 5)", () => {
  it("keeps share locked below 20 winner clicks", () => {
    expect(COMPARE_KIT_SHARE_UNLOCK_CLICKS).toBe(20);
    expect(isCompareKitShareUnlocked(0)).toBe(false);
    expect(isCompareKitShareUnlocked(19)).toBe(false);
  });

  it("unlocks share at 20 winner clicks with a static city template", () => {
    expect(isCompareKitShareUnlocked(20)).toBe(true);
    const seoul = getCompareKit("seoul-5d-summer")!;
    const message = compareKitShareTemplate({
      city: seoul.destination,
      kitTitle: seoul.title,
    });
    expect(message).toContain(seoul.destination);
    expect(message.toLowerCase()).not.toMatch(/paid ua|ads? campaign/);
  });

  it("unlocks share after 20 recorded winner clicks", () => {
    expect(getCompareWinnerClickCount()).toBe(0);
    for (let i = 0; i < 19; i += 1) {
      recordCompareWinnerClick();
    }
    expect(isCompareKitShareUnlocked(getCompareWinnerClickCount())).toBe(false);
    recordCompareWinnerClick();
    expect(isCompareKitShareUnlocked(getCompareWinnerClickCount())).toBe(true);
  });
});

describe("Compare kit one reminder max (#2122 rank 6)", () => {
  it("uses shop 24h and travel 72h windows aligned to packing vs flight/hotel/grab", () => {
    expect(COMPARE_REMINDER_SHOP_MS).toBe(24 * 60 * 60 * 1000);
    expect(COMPARE_REMINDER_TRAVEL_MS).toBe(72 * 60 * 60 * 1000);
    expect(compareReminderWindowMs("shop")).toBe(COMPARE_REMINDER_SHOP_MS);
    expect(compareReminderWindowMs("travel")).toBe(COMPARE_REMINDER_TRAVEL_MS);
    expect(reminderKindForRow("packing")).toBe("shop");
    expect(reminderKindForRow("flight")).toBe("travel");
    expect(reminderKindForRow("stay")).toBe("travel");
    expect(reminderKindForRow("local")).toBe("travel");
    expect(reminderKindForRow("transfer")).toBe("travel");
    const kinds = Object.keys(REMINDER_KIND_BY_ROW) as CompareKitRowKind[];
    expect(kinds).toEqual([
      "packing",
      "flight",
      "stay",
      "transfer",
      "local",
      "leave_home",
      "activity",
      "return_home",
      "exclusion",
    ]);
    expect(reminderKindForRow("leave_home")).toBeNull();
    expect(reminderKindForRow("activity")).toBeNull();
    expect(reminderKindForRow("return_home")).toBeNull();
    expect(reminderKindForRow("exclusion")).toBeNull();
  });

  it("accepts the first reminder for a kit and refuses a second", () => {
    const first = scheduleCompareKitReminder({
      kitSlug: "seoul-5d-summer",
      scheduledKitSlugs: [],
      kind: "travel",
    });
    expect(first).toEqual({
      ok: true,
      kitSlug: "seoul-5d-summer",
      windowMs: COMPARE_REMINDER_TRAVEL_MS,
    });
    const shopFirst = scheduleCompareKitReminder({
      kitSlug: "osaka-4d",
      scheduledKitSlugs: ["seoul-5d-summer"],
      kind: "shop",
    });
    expect(shopFirst).toEqual({
      ok: true,
      kitSlug: "osaka-4d",
      windowMs: COMPARE_REMINDER_SHOP_MS,
    });
    const second = scheduleCompareKitReminder({
      kitSlug: "seoul-5d-summer",
      scheduledKitSlugs: ["seoul-5d-summer"],
      kind: "shop",
    });
    expect(second).toEqual({ ok: false, reason: "already_scheduled" });
  });

  it("defaults mixed kits to travel 72h and packing-only kits to shop 24h", () => {
    expect(defaultReminderKindForKit(["packing", "flight", "stay"])).toBe(
      "travel",
    );
    expect(defaultReminderKindForKit(["packing"])).toBe("shop");
    expect(defaultReminderKindForKit(["leave_home", "exclusion"])).toBe("shop");
  });

  it("does not let a leaked slug snapshot schedule a reminder", () => {
    const leaked = [...scheduledCompareKitSlugs()];
    leaked.push("seoul-5d-summer");
    expect(rememberCompareKitReminder("seoul-5d-summer", "shop").ok).toBe(true);
  });

  it("rememberCompareKitReminder refuses a second schedule for the same slug", () => {
    const first = rememberCompareKitReminder("seoul-5d-summer", "travel");
    expect(first).toEqual({
      ok: true,
      kitSlug: "seoul-5d-summer",
      windowMs: COMPARE_REMINDER_TRAVEL_MS,
    });
    expect(rememberCompareKitReminder("seoul-5d-summer", "shop")).toEqual({
      ok: false,
      reason: "already_scheduled",
    });
  });
});

describe("Compare kit screen store wiring", () => {
  it("resyncs share unlock and reminders when the kit route focuses", () => {
    const src = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerCompareKitScreen.tsx"),
      "utf8",
    );
    expect(src).toContain("useFocusEffect");
    expect(src).toContain("getCompareWinnerClickCount()");
    expect(src).toContain("scheduledCompareKitSlugs()");
    expect(src).toContain("compareCopy.shareFailed");
    expect(src).toContain("let cancelled = false");
    expect(src).toContain(
      "if (!isCompareEnabled() || !compareLive || !kit || !authReady) return",
    );
    expect(src).toContain("setRankedBySlot({})");
    const mintIdentity = src.indexOf(
      "const identity = resolveMobileSessionIdentity(session);",
      src.indexOf("const mintRow"),
    );
    const mintClick = src.indexOf(
      "trackCompareWinnerClick",
      src.indexOf("const mintRow"),
    );
    expect(mintIdentity).toBeGreaterThan(-1);
    expect(mintIdentity).toBeLessThan(mintClick);
  });

  it("resets Compare session state from AppProviders", () => {
    const src = fs.readFileSync(
      path.join(mobileRoot, "src/providers/AppProviders.tsx"),
      "utf8",
    );
    expect(src).toContain("CompareSessionReset");
  });
});

describe("Compare session scope reset", () => {
  it("clears winner clicks and reminders when the account changes", () => {
    recordCompareWinnerClick();
    rememberCompareKitReminder("seoul-5d-summer", "travel");
    const first = applyCompareAccountScopeChange(undefined, "user-a");
    expect(first.reset).toBe(false);
    expect(getCompareWinnerClickCount()).toBe(1);
    const swapped = applyCompareAccountScopeChange(first.scope, "user-b");
    expect(swapped.reset).toBe(true);
    expect(getCompareWinnerClickCount()).toBe(0);
    expect(rememberCompareKitReminder("seoul-5d-summer", "shop").ok).toBe(true);
  });
});

describe("Compare share/reminder overlay copy", () => {
  it("translates new share and reminder strings to Thai and Vietnamese", () => {
    for (const english of [
      compareCopy.shareKitLocked,
      compareCopy.reminderAction,
      compareCopy.reminderSet,
      compareCopy.shareFailed,
    ]) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
    }
  });
});
