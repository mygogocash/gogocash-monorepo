import type { CampaignUpdatesSummary } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  activityTabAccessibilityLabel,
  formatActivityTabBadge,
  resolveActivityTabUnread,
} from "@mobile/chat/activityTabUnread";
import type { ChatSummaryState } from "@mobile/chat/campaignUpdatesResource";
import {
  formatUnreadCount,
  messagesUnreadTotal,
  resolveMessageTimestamp,
  type SupportChatSummary,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/*
 * Boundary sweeps for the Messages segment and the Activity tab badge: every
 * count the server can send around the caps, and the Bangkok day edges the
 * row timestamps switch on.
 */

const updates = (unread: number, hasMore = false): ChatSummaryState<CampaignUpdatesSummary> =>
  ({
    kind: "ready",
    data: { unread_count: unread, has_more_unread: hasMore, latest: null },
  }) as ChatSummaryState<CampaignUpdatesSummary>;

const support = (unread: number): ChatSummaryState<SupportChatSummary> => ({
  kind: "ready",
  data: {
    thread: { state: "waiting_for_you", unread_count: unread, last_message_at: "2026-09-27T03:00:00.000Z" },
  },
});

const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
  english.replace(/\{(\w+)\}/g, (_, key: string) => String(values?.[key] ?? `{${key}}`));

describe("unread counts across the caps", () => {
  it("the Messages pill reads the exact total up to 99, then 99+, for every split of support and updates", () => {
    for (let supportUnread = 0; supportUnread <= 60; supportUnread += 3) {
      for (const updatesUnread of [0, 1, 38, 39, 40, 98, 99]) {
        const total = messagesUnreadTotal(updates(updatesUnread), support(supportUnread));
        const sum = supportUnread + updatesUnread;
        expect(total).toEqual({ count: sum, hasMore: false });
        expect(formatUnreadCount(total!.count, total!.hasMore)).toBe(sum > 99 ? "99+" : String(sum));
      }
    }
    // The server capped updates at 99 and has more: 99+ whatever support adds.
    const capped = messagesUnreadTotal(updates(99, true), support(0))!;
    expect(formatUnreadCount(capped.count, capped.hasMore)).toBe("99+");
  });

  it("the tab badge reads 1–9 then 9+, and its label carries the real count (99+ past the cap)", () => {
    for (let supportUnread = 0; supportUnread <= 12; supportUnread += 1) {
      for (const updatesUnread of [0, 1, 8, 98, 99]) {
        const unread = resolveActivityTabUnread({
          gate: "on",
          updates: updates(updatesUnread),
          support: support(supportUnread),
        });
        const sum = supportUnread + updatesUnread;
        if (sum === 0) {
          expect(unread).toBeNull();
          expect(activityTabAccessibilityLabel(tc, unread)).toBe("Activity");
          continue;
        }
        expect(formatActivityTabBadge(unread)).toBe(sum > 9 ? "9+" : String(sum));
        const label = activityTabAccessibilityLabel(tc, unread);
        if (sum === 1) expect(label).toBe("Activity, 1 unread message");
        else expect(label).toBe(`Activity, ${sum > 99 ? "99+" : sum} unread messages`);
      }
    }
  });

  it("never shows a count the server did not give, whatever the gate", () => {
    const loading: ChatSummaryState<SupportChatSummary> = { kind: "loading" };
    for (const gate of ["off", "pending"] as const) {
      expect(resolveActivityTabUnread({ gate, updates: updates(5), support: support(5) })).toBeNull();
    }
    expect(resolveActivityTabUnread({ gate: "on", updates: { kind: "loading" }, support: loading })).toBeNull();
  });
});

describe("row timestamps at the Bangkok day edges", () => {
  // 2026-09-27 00:00 in Bangkok is 2026-09-26 17:00 UTC.
  const MIDNIGHT = Date.parse("2026-09-26T17:00:00.000Z");
  const DAY = 24 * 3_600_000;
  const NOW = MIDNIGHT + 10 * 3_600_000;

  it("00:00 is today's clock time; a millisecond earlier is Yesterday; the day before that is a date", () => {
    expect(resolveMessageTimestamp(new Date(MIDNIGHT).toISOString(), NOW, "en")).toEqual({
      kind: "time",
      text: "00:00",
    });
    expect(resolveMessageTimestamp(new Date(MIDNIGHT - 1).toISOString(), NOW, "en")).toEqual({ kind: "yesterday" });
    expect(resolveMessageTimestamp(new Date(MIDNIGHT - DAY).toISOString(), NOW, "en")).toEqual({ kind: "yesterday" });
    expect(resolveMessageTimestamp(new Date(MIDNIGHT - DAY - 1).toISOString(), NOW, "en")).toEqual({
      kind: "date",
      text: "25 Sept",
    });
  });

  it("'now' exactly at Bangkok midnight moves the edges with it", () => {
    expect(resolveMessageTimestamp(new Date(MIDNIGHT - 1).toISOString(), MIDNIGHT, "en")).toEqual({
      kind: "yesterday",
    });
    expect(resolveMessageTimestamp(new Date(MIDNIGHT).toISOString(), MIDNIGHT, "en").kind).toBe("time");
  });
});
