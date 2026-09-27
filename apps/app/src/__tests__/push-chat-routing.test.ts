import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const track = vi.hoisted(() => vi.fn());
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (event: string, payload: unknown) => track(event, payload),
}));

import { chatQueryPrefixesForPush } from "@mobile/chat/chatPushRefresh";
import { resolveUnmatchedRouteRedirect } from "@mobile/navigation/unmatchedRouteRedirect";
import {
  classifyPushNotification,
  createNotificationResponseGate,
  notificationContentData,
  notificationResponseData,
  notificationResponsePath,
  pushTapPath,
  shouldSuppressForegroundPush,
} from "@mobile/push/pushLifecycle";
import { trackPushOpened } from "@mobile/push/pushOpenedTelemetry";

/*
 * S9 — push integration for the Activity tab's Messages (in-app support chat
 * plan §9, §10.1, §15): classify from `data` only, keep the banner away from
 * the screen that is already showing the message, refresh the chat queries
 * on receipt, route taps (with the `/wallet/*` fallback for older payloads),
 * and report `push_opened` with the type and campaign id only.
 */

const CAMPAIGN = "6512a1b2c3d4e5f6a7b8c9d0";
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (file: string) => fs.readFileSync(path.join(mobileRoot, file), "utf8");

const updatePush = {
  tag: "gogocash-0123456789abcdef01234567",
  path: `/wallet/updates?focus=${CAMPAIGN}`,
  campaign_id: CAMPAIGN,
};
const supportPush = { tag: "gogocash-89abcdef0123456789abcdef", path: "/wallet/support" };
const withdrawalPush = { tag: "gogocash-fedcba9876543210fedcba98", path: "/wallet" };

function response(data: unknown, identifier?: string, actionIdentifier?: string) {
  return {
    actionIdentifier,
    notification: { request: { identifier, content: { data } } },
  };
}

describe("classifyPushNotification", () => {
  it("an inbox campaign push belongs to the updates feed", () => {
    expect(classifyPushNotification(updatePush)).toEqual({
      type: "campaign",
      campaignId: CAMPAIGN,
      surface: "updates",
    });
  });

  it("a push-only campaign that opens a shop is a campaign with no chat screen", () => {
    expect(
      classifyPushNotification({ campaign_id: CAMPAIGN.toUpperCase(), path: "/shop/abc" }),
    ).toEqual({ type: "campaign", campaignId: CAMPAIGN, surface: null });
  });

  it("a support reply is recognised by its path (the dispatcher overwrites tag)", () => {
    expect(classifyPushNotification(supportPush)).toEqual({
      type: "support_reply",
      campaignId: null,
      surface: "support",
    });
    expect(classifyPushNotification({ path: "/wallet/support/" }).type).toBe("support_reply");
  });

  it("everything else is transactional, and a malformed campaign id is dropped", () => {
    expect(classifyPushNotification(withdrawalPush)).toEqual({
      type: "transactional",
      campaignId: null,
      surface: null,
    });
    expect(classifyPushNotification({ campaign_id: "not-an-id", path: "/wallet" }).type).toBe(
      "transactional",
    );
    expect(classifyPushNotification(null).type).toBe("transactional");
    expect(classifyPushNotification(["/wallet/support"]).type).toBe("transactional");
  });

  it("an unsafe path is never a chat screen", () => {
    expect(classifyPushNotification({ path: "//evil.test/wallet/support" }).surface).toBeNull();
    expect(
      classifyPushNotification({ campaign_id: CAMPAIGN, path: "https://evil.test/wallet/updates" })
        .surface,
    ).toBeNull();
  });
});

describe("foreground banner suppression", () => {
  it("an update is shown even while the updates feed is open (plan §9: update 'Shown')", () => {
    // The received listener refetches the feed, and the feed marks the new item read.
    expect(shouldSuppressForegroundPush(updatePush, "/wallet/updates")).toBe(false);
    expect(shouldSuppressForegroundPush(updatePush, "/wallet/updates/")).toBe(false);
  });

  it("no banner for a support reply while the support thread is open", () => {
    expect(shouldSuppressForegroundPush(supportPush, "/wallet/support")).toBe(true);
    expect(shouldSuppressForegroundPush(supportPush, "/wallet/support/")).toBe(true);
  });

  it("shows it anywhere else, including the other chat screen and the Messages segment", () => {
    expect(shouldSuppressForegroundPush(updatePush, "/wallet/support")).toBe(false);
    expect(shouldSuppressForegroundPush(supportPush, "/wallet/updates")).toBe(false);
    expect(shouldSuppressForegroundPush(updatePush, "/wallet")).toBe(false);
    expect(shouldSuppressForegroundPush(supportPush, "/")).toBe(false);
    expect(shouldSuppressForegroundPush(updatePush, null)).toBe(false);
  });

  it("never hides a push that is not a chat message", () => {
    expect(shouldSuppressForegroundPush(withdrawalPush, "/wallet")).toBe(false);
    expect(
      shouldSuppressForegroundPush({ campaign_id: CAMPAIGN, path: "/shop/abc" }, "/wallet/updates"),
    ).toBe(false);
    expect(shouldSuppressForegroundPush(null, "/wallet/support")).toBe(false);
  });
});

describe("chat queries refreshed by a push received in the foreground", () => {
  it("an update refreshes the member's updates, a reply the member's support", () => {
    expect(chatQueryPrefixesForPush(classifyPushNotification(updatePush), "user-a")).toEqual([
      ["campaign-updates", "user-a"],
    ]);
    expect(chatQueryPrefixesForPush(classifyPushNotification(supportPush), "user-a")).toEqual([
      ["support-chat", "user-a"],
    ]);
  });

  it("other pushes, or no signed-in member, refresh nothing", () => {
    expect(chatQueryPrefixesForPush(classifyPushNotification(withdrawalPush), "user-a")).toEqual(
      [],
    );
    expect(chatQueryPrefixesForPush(classifyPushNotification(updatePush), null)).toEqual([]);
  });
});

describe("push tap routing", () => {
  it("opens the push's own chat screen through safeNotificationPath", () => {
    expect(notificationResponsePath(response(updatePush))).toBe(
      `/wallet/updates?focus=${CAMPAIGN}`,
    );
    expect(notificationResponsePath(response(supportPush))).toBe("/wallet/support");
    expect(notificationResponsePath(response({ path: "//evil.test" }))).toBeNull();
  });

  it("reads data from a notification and from a response alike", () => {
    expect(notificationContentData(response(supportPush).notification)).toEqual(supportPush);
    expect(notificationResponseData(response(supportPush))).toEqual(supportPush);
    expect(notificationResponseData(response("not-an-object"))).toBeNull();
    expect(notificationResponseData(null)).toBeNull();
  });

  it("a chat push opens its screen with src=push, keeping the push's own parameters", () => {
    const tap = (data: unknown) =>
      pushTapPath(notificationResponsePath(response(data)), classifyPushNotification(data));
    expect(tap(updatePush)).toBe(`/wallet/updates?focus=${CAMPAIGN}&src=push`);
    expect(tap(supportPush)).toBe("/wallet/support?src=push");
    // A src already on the path is replaced, never doubled; the hash is kept.
    expect(tap({ path: "/wallet/support?src=line_ack#latest" })).toBe(
      "/wallet/support?src=push#latest",
    );
  });

  it("other pushes, and no path, open exactly what was sent", () => {
    const tap = (data: unknown) =>
      pushTapPath(notificationResponsePath(response(data)), classifyPushNotification(data));
    expect(tap(withdrawalPush)).toBe("/wallet");
    expect(tap({ campaign_id: CAMPAIGN, path: "/shop/abc?x=1" })).toBe("/shop/abc?x=1");
    expect(tap({ path: "//evil.test/wallet/support" })).toBeNull();
    expect(pushTapPath(null, { surface: "updates" })).toBeNull();
  });

  it("a cold-start tap seen by both the listener and the last-response read is handled once", () => {
    const firstSight = createNotificationResponseGate();
    const tap = response(updatePush, "notification-1", "expo.modules.notifications.actions.DEFAULT");
    expect(firstSight(tap)).toBe(true);
    expect(firstSight(tap)).toBe(false);
    expect(firstSight(response(updatePush, "notification-2"))).toBe(true);
    // No identifier: never swallowed.
    expect(firstSight(response(updatePush))).toBe(true);
    expect(firstSight(response(updatePush))).toBe(true);
  });

  it("forgets old taps past its capacity", () => {
    const firstSight = createNotificationResponseGate(2);
    expect(firstSight(response(supportPush, "a"))).toBe(true);
    expect(firstSight(response(supportPush, "b"))).toBe(true);
    expect(firstSight(response(supportPush, "c"))).toBe(true);
    expect(firstSight(response(supportPush, "a"))).toBe(true);
  });
});

describe("unknown /wallet/* fallback (older payloads)", () => {
  it("lands any /wallet child this build lacks on the Messages segment", () => {
    expect(resolveUnmatchedRouteRedirect("/wallet/support")).toBe("/wallet?tab=messages");
    expect(resolveUnmatchedRouteRedirect("/wallet/support/")).toBe("/wallet?tab=messages");
    expect(resolveUnmatchedRouteRedirect("/wallet/something-new?src=push")).toBe(
      "/wallet?tab=messages",
    );
  });

  it("leaves every other unknown path to expo-router's own screen", () => {
    for (const pathname of ["/wallet", "/wallet/", "/walletx/support", "/chat/support", "/", ""]) {
      expect(resolveUnmatchedRouteRedirect(pathname)).toBeNull();
    }
    expect(resolveUnmatchedRouteRedirect(undefined)).toBeNull();
  });

  it("is mounted as app/+not-found.tsx, falling back to expo-router's Unmatched", () => {
    const route = read("app/+not-found.tsx");
    expect(route).toContain("resolveUnmatchedRouteRedirect(pathname)");
    expect(route).toContain("<Redirect");
    expect(route).toContain("<Unmatched />");
  });
});

describe("push_opened", () => {
  beforeEach(() => track.mockClear());

  it("a campaign tap carries the type and campaign id only", () => {
    trackPushOpened(classifyPushNotification({ ...updatePush, title: "x", body: "y" }));
    expect(track).toHaveBeenCalledWith("push_opened", {
      notification_type: "campaign",
      campaign_id: CAMPAIGN,
    });
  });

  it("a support or account tap carries the type only", () => {
    trackPushOpened(classifyPushNotification(supportPush));
    trackPushOpened(classifyPushNotification(withdrawalPush));
    expect(track.mock.calls).toEqual([
      ["push_opened", { notification_type: "support_reply" }],
      ["push_opened", { notification_type: "transactional" }],
    ]);
  });

  it("never carries a path, tag, title, body or guessed send time", () => {
    trackPushOpened(classifyPushNotification({ ...updatePush, title: "Hi", body: "5% back" }));
    const payload = JSON.stringify(track.mock.calls);
    for (const leak of ["/wallet", "gogocash-", "Hi", "5%", "hours_since_sent", "path", "tag"]) {
      expect(payload).not.toContain(leak);
    }
  });
});

describe("native bridge wiring (source-pinned)", () => {
  const bridge = read("src/push/PushNotificationBridge.native.tsx");
  const adapter = read("src/push/expoNotificationsAdapter.ts");

  it("the foreground handler applies the suppression policy with the route on top", () => {
    expect(bridge).toContain("configureForegroundNotificationHandler((data) =>");
    expect(bridge).toContain("shouldSuppressForegroundPush(data, foregroundPathname)");
    expect(bridge).toContain("foregroundPathname = pathname;");
    expect(adapter).toContain("shouldShowBanner: !silent");
    expect(adapter).toContain("shouldShowList: !silent");
  });

  it("a push received while open invalidates the member's chat queries", () => {
    expect(bridge).toContain("addNotificationReceivedListener(");
    expect(bridge).toContain("chatQueryPrefixesForPush(push, scopeRef.current)");
    expect(bridge).toContain("queryClient.invalidateQueries({ queryKey })");
    expect(bridge).toContain("return () => removeReceivedListener();");
    expect(adapter).toContain("Notifications.addNotificationReceivedListener(listener)");
  });

  it("a tap reports push_opened once and routes through safeNotificationPath", () => {
    const navigate = bridge.slice(bridge.indexOf("const navigate = "));
    expect(navigate).toContain("pushTapPath(notificationResponsePath(response), push)");
    expect(navigate.indexOf("firstSightOfResponse(response)")).toBeLessThan(
      navigate.indexOf("trackPushOpened("),
    );
    expect(navigate.indexOf("trackPushOpened(")).toBeLessThan(
      navigate.indexOf("notificationResponsePath(response)"),
    );
  });
});
