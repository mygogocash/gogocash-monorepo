import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { CampaignUpdateItem, CampaignUpdatesSummary } from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatSummaryState } from "@mobile/chat/campaignUpdatesResource";
import {
  isChatHubEnabled,
  isSupportChatEnabled,
  resolveChatFlagEnabled,
} from "@mobile/config/featureFlags";
import { translateCopy } from "@mobile/i18n/messages";
import {
  chatSurfaceHref,
  countUnreadUpdates,
  findUpdateIndex,
  formatUnreadCount,
  isSupportThreadRouteAvailable,
  messagesUnreadTotal,
  parseActivityHubTab,
  parseUpdateFocus,
  readThroughForFeed,
  resolveActivityHubView,
  resolveChatEntryPoint,
  resolveChatGate,
  resolveMessageTimestamp,
  resolveUpdateExpiry,
  supportRowPreview,
  supportUnreadCount,
  takeNewlyViewed,
  updateCtaVisible,
  updatesUnreadCount,
  type SupportChatSummary,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

const ready = <T,>(data: T): ChatSummaryState<T> => ({ kind: "ready", data });
const OFF = { kind: "off" } as const;
const DISABLED = { kind: "disabled" } as const;
const LOADING = { kind: "loading" } as const;

const summary = (unread: number, hasMore = false): CampaignUpdatesSummary => ({
  unread_count: unread,
  has_more_unread: hasMore,
  latest: { id: "6512a1b2c3d4e5f6a7b8c9d0", title: "New shops this week", sent_at: "2026-09-27T03:00:00.000Z" },
});

function item(overrides: Partial<CampaignUpdateItem> = {}): CampaignUpdateItem {
  return {
    id: "6512a1b2c3d4e5f6a7b8c9d0",
    category: "service",
    title: "Title",
    body: "Body",
    cta: { label: "Open", path: "/quest" },
    sent_at: "2026-09-27T03:00:00.000Z",
    expires_at: null,
    state: "active",
    unread: false,
    ...overrides,
  };
}

describe("chat app flags (fail-closed, D-16)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("given anything but the literal 1 > then the flag stays off", () => {
    for (const value of [undefined, "", "0", "true", "yes", " 1", "1 "]) {
      expect(resolveChatFlagEnabled(value)).toBe(false);
    }
    expect(resolveChatFlagEnabled("1")).toBe(true);
  });

  it("given the env is unset > then both surfaces are off", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "");
    expect(isChatHubEnabled()).toBe(false);
    expect(isSupportChatEnabled()).toBe(false);
  });

  it('given "1" > then each flag turns on independently', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
    expect(isChatHubEnabled()).toBe(true);
    expect(isSupportChatEnabled()).toBe(false);
  });
});

describe("chat flag pins (source-pinned, fail-closed)", () => {
  const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const read = (file: string) => fs.readFileSync(path.join(mobileRoot, file), "utf8");

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=0 and forwards both chat flags to the bundle",
    (file) => {
      const src = read(file);
      for (const flag of ["EXPO_PUBLIC_ENABLE_CHAT_HUB", "EXPO_PUBLIC_ENABLE_SUPPORT_CHAT"]) {
        expect(src).toMatch(new RegExp(`^ARG ${flag}=0$`, "m"));
        expect(src).toContain(`${flag}=$${flag}`);
      }
    },
  );

  it('eas.json store profiles pin both chat flags to "0"', () => {
    const eas = JSON.parse(read("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    for (const profile of ["closedtest", "beta", "production"]) {
      expect(eas.build[profile].env?.EXPO_PUBLIC_ENABLE_CHAT_HUB, profile).toBe("0");
      expect(eas.build[profile].env?.EXPO_PUBLIC_ENABLE_SUPPORT_CHAT, profile).toBe("0");
    }
  });
});

describe("hub segment in the URL", () => {
  it("selects Messages only for tab=messages", () => {
    expect(parseActivityHubTab("messages")).toBe("messages");
    expect(parseActivityHubTab(["messages", "x"])).toBe("messages");
    for (const value of [undefined, "", "Messages", "activity", "chat", 1, null]) {
      expect(parseActivityHubTab(value)).toBe("activity");
    }
  });

  it("maps ?src= onto the analytics enum and never passes a raw value", () => {
    expect(resolveChatEntryPoint("line_rich_menu", "deep_link")).toBe("line_rich_menu");
    expect(resolveChatEntryPoint("https://evil.example", "deep_link")).toBe("deep_link");
    expect(resolveChatEntryPoint(undefined, "activity_tab")).toBe("activity_tab");
    expect(chatSurfaceHref("/wallet/updates", "activity_messages")).toBe(
      "/wallet/updates?src=activity_messages",
    );
  });
});

describe("hub gates and view", () => {
  it("waits for the market's chrome before deciding, because the compiled default is Off", () => {
    expect(resolveChatGate(false, "live", true)).toBe("off");
    expect(resolveChatGate(true, "live", false)).toBe("on");
    expect(resolveChatGate(true, "hidden", false)).toBe("pending");
    expect(resolveChatGate(true, "hidden", true)).toBe("off");
    expect(resolveChatGate(true, undefined, true)).toBe("off");
  });

  it("flag or slot off > no control and today's Activity, even for tab=messages", () => {
    expect(
      resolveActivityHubView({ gate: "off", requested: "messages", updates: OFF, support: OFF }),
    ).toEqual({ showControl: false, segment: "activity" });
  });

  it("chrome pending > a Messages deep link waits instead of flashing Activity", () => {
    expect(
      resolveActivityHubView({ gate: "pending", requested: "messages", updates: OFF, support: OFF }),
    ).toEqual({ showControl: false, segment: "pending" });
    expect(
      resolveActivityHubView({ gate: "pending", requested: "activity", updates: OFF, support: OFF }),
    ).toEqual({ showControl: false, segment: "activity" });
  });

  it("both rows off (404 / flag / slot) > the control disappears", () => {
    expect(
      resolveActivityHubView({ gate: "on", requested: "messages", updates: DISABLED, support: OFF }),
    ).toEqual({ showControl: false, segment: "activity" });
  });

  it("one row live or loading > the control shows and follows the URL", () => {
    expect(
      resolveActivityHubView({ gate: "on", requested: "messages", updates: LOADING, support: OFF }),
    ).toEqual({ showControl: true, segment: "messages" });
    expect(
      resolveActivityHubView({
        gate: "on",
        requested: "activity",
        updates: ready(summary(0)),
        support: DISABLED,
      }),
    ).toEqual({ showControl: true, segment: "activity" });
  });

  it("shows the support row now that S12 registers the /wallet/support screen", () => {
    expect(isSupportThreadRouteAvailable()).toBe(true);
  });
});

describe("unread counts (server truth only)", () => {
  it("caps the pill at 99+", () => {
    expect(formatUnreadCount(0)).toBe("0");
    expect(formatUnreadCount(7)).toBe("7");
    expect(formatUnreadCount(99)).toBe("99");
    expect(formatUnreadCount(99, true)).toBe("99+");
    expect(formatUnreadCount(140)).toBe("99+");
  });

  it("reports no count until the server answers", () => {
    expect(updatesUnreadCount(LOADING)).toBeNull();
    expect(updatesUnreadCount({ kind: "error" })).toBeNull();
    expect(updatesUnreadCount(ready(summary(3)))).toBe(3);
    expect(supportUnreadCount(OFF)).toBeNull();
    expect(supportUnreadCount(ready<SupportChatSummary>({ thread: null }))).toBe(0);
    expect(messagesUnreadTotal(LOADING, OFF)).toBeNull();
  });

  it("adds support and updates for the Messages pill", () => {
    const support = ready<SupportChatSummary>({
      thread: { state: "waiting_for_you", unread_count: 2, last_message_at: "2026-09-27T01:00:00.000Z" },
    });
    expect(messagesUnreadTotal(ready(summary(3)), support)).toEqual({ count: 5, hasMore: false });
    expect(messagesUnreadTotal(ready(summary(99, true)), OFF)).toEqual({ count: 99, hasMore: true });
  });
});

describe("support row preview", () => {
  it("prompts when there is no conversation and states the server's thread state otherwise", () => {
    expect(supportRowPreview(null)).toBe("Ask about missing cashback, withdrawals or coupons");
    const at = "2026-09-27T01:00:00.000Z";
    expect(supportRowPreview({ state: "with_team", unread_count: 0, last_message_at: at })).toBe(
      "Our team will reply here",
    );
    expect(
      supportRowPreview({ state: "waiting_for_you", unread_count: 1, last_message_at: at }),
    ).toBe("GoGoCash Support replied");
    expect(supportRowPreview({ state: "closed", unread_count: 0, last_message_at: at })).toBe(
      "Conversation closed",
    );
    expect(supportRowPreview({ state: "new", unread_count: 0, last_message_at: null })).toBe(
      "Ask about missing cashback, withdrawals or coupons",
    );
  });
});

describe("times in Asia/Bangkok", () => {
  // 2026-09-27 10:00 Bangkok = 03:00Z.
  const now = Date.parse("2026-09-27T03:00:00.000Z");

  it("shows today's clock time, Yesterday, then the short date", () => {
    expect(resolveMessageTimestamp("2026-09-27T01:05:00.000Z", now, "en")).toEqual({
      kind: "time",
      text: "08:05",
    });
    // 23:30 Bangkok the day before.
    expect(resolveMessageTimestamp("2026-09-26T16:30:00.000Z", now, "en")).toEqual({
      kind: "yesterday",
    });
    expect(resolveMessageTimestamp("2026-07-03T05:00:00.000Z", now, "en")).toEqual({
      kind: "date",
      text: "3 Jul",
    });
  });

  it("shows nothing for a missing or unreadable time", () => {
    expect(resolveMessageTimestamp(null, now, "en")).toEqual({ kind: "none" });
    expect(resolveMessageTimestamp("not a date", now, "en")).toEqual({ kind: "none" });
  });
});

describe("update expiry", () => {
  const now = Date.parse("2026-09-27T03:00:00.000Z");

  it("reads the server's expired state and a passed expires_at as ended", () => {
    expect(resolveUpdateExpiry(item({ state: "expired" }), now, "en")).toEqual({ kind: "ended" });
    expect(
      resolveUpdateExpiry(item({ expires_at: "2026-09-27T02:59:00.000Z" }), now, "en"),
    ).toEqual({ kind: "ended" });
  });

  it('shows "Ends in {n}h" under a day and the Bangkok date otherwise', () => {
    expect(
      resolveUpdateExpiry(item({ expires_at: "2026-09-27T08:30:00.000Z" }), now, "en"),
    ).toEqual({ kind: "ends_in_hours", hours: 5 });
    expect(
      resolveUpdateExpiry(item({ expires_at: "2026-09-27T04:00:00.000Z" }), now, "en"),
    ).toEqual({ kind: "ends_in_hours", hours: 1 });
    // Under an hour never rounds up to "1h" (product truth: no invented time).
    expect(
      resolveUpdateExpiry(item({ expires_at: "2026-09-27T03:20:00.000Z" }), now, "en"),
    ).toEqual({ kind: "ends_soon" });
    expect(
      resolveUpdateExpiry(item({ expires_at: "2026-09-27T03:05:00.000Z" }), now, "en"),
    ).toEqual({ kind: "ends_soon" });
    expect(
      resolveUpdateExpiry(item({ expires_at: "2026-09-27T03:59:59.000Z" }), now, "en"),
    ).toEqual({ kind: "ends_soon" });
    // en-GB ICU spells September "Sept"; either is the right day.
    const endsOn = resolveUpdateExpiry(item({ expires_at: "2026-09-30T10:00:00.000Z" }), now, "en");
    expect(endsOn.kind).toBe("ends_on");
    expect(endsOn.kind === "ends_on" ? endsOn.date : "").toMatch(/^30 Sept?$/);
    expect(resolveUpdateExpiry(item(), now, "en")).toEqual({ kind: "none" });
  });

  it("drops the button once ended, and when there is none", () => {
    expect(updateCtaVisible(item(), { kind: "none" })).toBe(true);
    expect(updateCtaVisible(item(), { kind: "ended" })).toBe(false);
    expect(updateCtaVisible(item({ cta: null }), { kind: "none" })).toBe(false);
  });
});

describe("feed read marking, focus and views", () => {
  it("marks read through the newest loaded item, only when something is unread", () => {
    expect(readThroughForFeed([item({ unread: false })])).toBeNull();
    expect(
      readThroughForFeed([
        item({ id: "a".repeat(24), unread: true, sent_at: "2026-09-27T03:00:00.000Z" }),
        item({ id: "b".repeat(24), unread: false, sent_at: "2026-09-26T03:00:00.000Z" }),
      ]),
    ).toBe("2026-09-27T03:00:00.000Z");
    expect(countUnreadUpdates([item({ unread: true }), item({ unread: false })])).toBe(1);
  });

  it("accepts only a campaign ObjectId as ?focus=", () => {
    expect(parseUpdateFocus("6512a1b2c3d4e5f6a7b8c9d0")).toBe("6512a1b2c3d4e5f6a7b8c9d0");
    expect(parseUpdateFocus("../../x")).toBeNull();
    expect(parseUpdateFocus(undefined)).toBeNull();
    expect(findUpdateIndex([item()], "6512a1b2c3d4e5f6a7b8c9d0")).toBe(0);
    expect(findUpdateIndex([item()], null)).toBe(-1);
  });

  it("reports each card as viewed once per feed", () => {
    const seen = new Set<string>();
    expect(takeNewlyViewed(seen, ["a", "b"])).toEqual(["a", "b"]);
    expect(takeNewlyViewed(seen, ["b", "c"])).toEqual(["c"]);
  });
});

describe("copy coverage", () => {
  it("every Messages and updates string resolves in Thai and Vietnamese", () => {
    const strings = [
      "Messages",
      "Activity sections",
      "GoGoCash updates",
      "GoGoCash Support",
      "Ask about missing cashback, withdrawals or coupons",
      "Our team will reply here",
      "GoGoCash Support replied",
      "Conversation closed",
      "Couldn't load messages",
      "You're offline",
      "Loading messages",
      "{count} unread",
      "Offer",
      "Ends {date}",
      "Ends in {count}h",
      "Ends in under 1h",
      "Messages, {count} unread",
      "Ended",
      "This offer has ended",
      "Read more",
      "Show less",
      "Updates from GoGoCash will appear here",
      "New shops, cashback boosts and important account news.",
      "Can't load updates",
      "Loading updates",
      "Unread",
      "Couldn't load more updates",
      "Loading more updates",
      "Yesterday",
      "Try again",
      "Back",
      "Check your connection and try again.",
    ];
    for (const locale of ["th", "vi"] as const) {
      expect(strings.filter((s) => translateCopy(s, locale) === s), locale).toEqual([]);
    }
  });
});
