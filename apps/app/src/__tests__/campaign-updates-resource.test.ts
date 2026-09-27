import { beforeEach, describe, expect, it, vi } from "vitest";

const bus = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (event: string, payload: unknown) => bus.track(event, payload),
}));

import { ApiError } from "@mobile/api/client";
import {
  campaignUpdatesPagePath,
  campaignUpdatesSummaryPath,
  classifyChatResourceError,
  flattenCampaignUpdatePages,
  parseCampaignUpdateItem,
  parseCampaignUpdatesPage,
  parseCampaignUpdatesSummary,
  toChatSummaryState,
} from "@mobile/chat/campaignUpdatesResource";
import {
  campaignUpdatesFeedQueryKey,
  campaignUpdatesSummaryQueryKey,
  supportChatSummaryQueryKey,
} from "@mobile/chat/chatQueryKeys";
import {
  trackChatHubOpened,
  trackUpdateCtaTapped,
  trackUpdateViewed,
  trackUpdatesFeedOpened,
} from "@mobile/chat/chatTelemetry";
import { parseSupportChatSummary } from "@mobile/chat/supportChatSummaryResource";

const ID = "6512a1b2c3d4e5f6a7b8c9d0";

const rawItem = (overrides: Record<string, unknown> = {}) => ({
  id: ID,
  category: "promotional",
  title: "Double cashback weekend",
  body: "Shop this weekend.",
  cta: { label: "Shop now", path: "/shop/abc" },
  sent_at: "2026-09-27T03:00:00.000Z",
  expires_at: "2026-09-30T03:00:00.000Z",
  state: "active",
  unread: true,
  ...overrides,
});

describe("summary parsing (untrusted payload)", () => {
  it("keeps a well-formed summary", () => {
    expect(
      parseCampaignUpdatesSummary({
        unread_count: 3,
        has_more_unread: false,
        latest: { id: ID, title: "Hi", sent_at: "2026-09-27T03:00:00.000Z" },
      }),
    ).toEqual({
      unread_count: 3,
      has_more_unread: false,
      latest: { id: ID, title: "Hi", sent_at: "2026-09-27T03:00:00.000Z" },
    });
    expect(parseCampaignUpdatesSummary({ unread_count: 0, has_more_unread: false, latest: null }))
      .toEqual({ unread_count: 0, has_more_unread: false, latest: null });
  });

  it("refuses anything that would put an invented count on screen", () => {
    for (const payload of [
      null,
      {},
      { unread_count: "3", has_more_unread: false, latest: null },
      { unread_count: -1, has_more_unread: false, latest: null },
      { unread_count: 1.5, has_more_unread: false, latest: null },
      { unread_count: 100, has_more_unread: false, latest: null },
      { unread_count: 1, latest: null },
      { unread_count: 1, has_more_unread: false, latest: { id: ID, title: "x", sent_at: "nope" } },
    ]) {
      expect(parseCampaignUpdatesSummary(payload)).toBeNull();
    }
  });
});

describe("item and page parsing", () => {
  it("keeps a valid item and re-checks the button path against the allowlist", () => {
    expect(parseCampaignUpdateItem(rawItem())?.cta).toEqual({ label: "Shop now", path: "/shop/abc" });
    for (const path of ["https://evil.example", "//evil.example", "/admin", "/shop/", "/shop/%2e%2e/x"]) {
      expect(parseCampaignUpdateItem(rawItem({ cta: { label: "Go", path } }))?.cta).toBeNull();
    }
  });

  it("never shows a button on an expired item", () => {
    expect(parseCampaignUpdateItem(rawItem({ state: "expired" }))?.cta).toBeNull();
  });

  it("drops malformed items instead of rendering guesses", () => {
    for (const overrides of [
      { id: "" },
      { category: "marketing" },
      { title: 5 },
      { sent_at: "yesterday" },
      { expires_at: "soon" },
      { state: "live" },
      { unread: "yes" },
    ]) {
      expect(parseCampaignUpdateItem(rawItem(overrides))).toBeNull();
    }
    const page = parseCampaignUpdatesPage({
      items: [rawItem(), rawItem({ id: "" }), "junk"],
      next_cursor: "abc",
    });
    expect(page?.items).toHaveLength(1);
    expect(page?.next_cursor).toBe("abc");
    expect(parseCampaignUpdatesPage({ items: "x", next_cursor: null })).toBeNull();
    expect(parseCampaignUpdatesPage({ items: [], next_cursor: 5 })).toBeNull();
  });

  it("flattens pages newest first, each campaign once", () => {
    const a = parseCampaignUpdateItem(rawItem())!;
    const b = parseCampaignUpdateItem(rawItem({ id: "b".repeat(24) }))!;
    expect(
      flattenCampaignUpdatePages([
        { items: [a], next_cursor: "c" },
        { items: [a, b], next_cursor: null },
      ]).map((item) => item.id),
    ).toEqual([ID, "b".repeat(24)]);
  });
});

describe("support summary parsing", () => {
  it("accepts no thread and a valid thread, refuses bad states", () => {
    expect(parseSupportChatSummary({ thread: null })).toEqual({ thread: null });
    expect(
      parseSupportChatSummary({
        thread: { state: "with_team", unread_count: 0, last_message_at: "2026-09-27T03:00:00.000Z" },
        topics: [],
      }),
    ).toEqual({
      thread: { state: "with_team", unread_count: 0, last_message_at: "2026-09-27T03:00:00.000Z" },
    });
    expect(parseSupportChatSummary({ thread: { state: "open", unread_count: 0, last_message_at: null } }))
      .toBeNull();
    expect(parseSupportChatSummary({ thread: { state: "new", unread_count: -2, last_message_at: null } }))
      .toBeNull();
    expect(parseSupportChatSummary({})).toBeNull();
  });
});

describe("error states", () => {
  it("404 hides the surface, a network failure is offline, anything else is an error", () => {
    expect(classifyChatResourceError(new ApiError("off", 404, "UPDATES_DISABLED"))).toBe("disabled");
    expect(classifyChatResourceError(new ApiError("net", 0, "NETWORK_ERROR"))).toBe("offline");
    expect(classifyChatResourceError(new ApiError("boom", 500))).toBe("error");
    expect(classifyChatResourceError(new Error("parse"))).toBe("error");
  });

  it("keeps the last good answer on a failed poll, except when the API switched it off", () => {
    const session = { active: true, pending: false };
    const data = { unread_count: 1 };
    expect(
      toChatSummaryState(true, session, {
        data,
        error: new ApiError("boom", 500),
        isError: true,
        isPending: false,
      }),
    ).toEqual({ kind: "ready", data });
    expect(
      toChatSummaryState(true, session, {
        data,
        error: new ApiError("off", 404),
        isError: true,
        isPending: false,
      }),
    ).toEqual({ kind: "disabled" });
    expect(
      toChatSummaryState(true, session, {
        data: undefined,
        error: new ApiError("net", 0, "NETWORK_ERROR"),
        isError: true,
        isPending: false,
      }),
    ).toEqual({ kind: "offline" });
  });

  it("a closed gate makes no request and a signed-out member sees nothing", () => {
    const query = { data: undefined, error: null, isError: false, isPending: true };
    expect(toChatSummaryState(false, { active: true, pending: false }, query)).toEqual({ kind: "off" });
    expect(toChatSummaryState(true, { active: false, pending: false }, query)).toEqual({ kind: "off" });
    expect(toChatSummaryState(true, { active: false, pending: true }, query)).toEqual({ kind: "loading" });
  });
});

describe("paths and cache keys", () => {
  it("builds member paths with a supported locale only", () => {
    expect(campaignUpdatesSummaryPath("th")).toBe("/notifications/updates/summary?locale=th");
    expect(campaignUpdatesSummaryPath("xx")).toBe("/notifications/updates/summary?locale=en");
    expect(campaignUpdatesPagePath("vi", null)).toBe("/notifications/updates?locale=vi&limit=20");
    expect(campaignUpdatesPagePath("en", "a+b/c")).toBe(
      "/notifications/updates?locale=en&limit=20&cursor=a%2Bb%2Fc",
    );
  });

  it("scopes every chat key by account, under a root the session bridge clears", () => {
    expect(campaignUpdatesSummaryQueryKey("user-a", "https://api", "th").slice(0, 2)).toEqual([
      "campaign-updates",
      "user-a",
    ]);
    expect(campaignUpdatesFeedQueryKey("user-a", "https://api", "th").slice(0, 2)).toEqual([
      "campaign-updates",
      "user-a",
    ]);
    expect(supportChatSummaryQueryKey("user-a", "https://api").slice(0, 2)).toEqual([
      "support-chat",
      "user-a",
    ]);
  });
});

describe("analytics payloads carry no text, URLs or exact counts (§15)", () => {
  beforeEach(() => bus.track.mockReset());

  it("bands unread counts and reports unknown when the server has not answered", () => {
    trackChatHubOpened({ entryPoint: "activity_tab", supportUnread: null, updatesUnread: 3 });
    trackUpdatesFeedOpened({ entryPoint: "activity_messages", unreadCount: 7 });
    expect(bus.track.mock.calls).toEqual([
      [
        "chat_hub_opened",
        { entry_point: "activity_tab", support_unread_band: "unknown", updates_unread_band: "2-5" },
      ],
      ["updates_feed_opened", { entry_point: "activity_messages", unread_band: "6+" }],
    ]);
  });

  it("sends only the campaign ObjectId, category and state for a card", () => {
    trackUpdateViewed({ campaignId: ID.toUpperCase(), category: "promotional" });
    trackUpdateCtaTapped({ campaignId: ID, category: "service", state: "active" });
    trackUpdateViewed({ campaignId: "/shop/abc", category: "service" });
    expect(bus.track.mock.calls).toEqual([
      ["update_viewed", { campaign_id: ID, category: "promotional" }],
      ["update_cta_tapped", { campaign_id: ID, category: "service", state: "active" }],
    ]);
    for (const [, payload] of bus.track.mock.calls) {
      const text = JSON.stringify(payload);
      expect(text).not.toMatch(/\/shop|Shop now|Double cashback|https?:/);
    }
  });
});
