import type { CampaignUpdatesSummary } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  messageTabAccessibilityLabel,
  formatActivityTabBadge,
  resolveActivityTabUnread,
} from "@mobile/chat/activityTabUnread";
import type { ChatSummaryState } from "@mobile/chat/campaignUpdatesResource";
import { translateCopy } from "@mobile/i18n/messages";
import type { SupportChatSummary } from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/*
 * S9 — the v2 Message tab unread badge (in-app support chat plan §10.1).
 * The count is the server's own (support + updates, as on the Messages pill);
 * no badge when a gate is closed, nothing is known, or the server says 0.
 */

function updatesReady(unread: number, hasMore = false): ChatSummaryState<CampaignUpdatesSummary> {
  return {
    kind: "ready",
    data: { unread_count: unread, has_more_unread: hasMore, latest: null },
  };
}

function supportReady(unread: number | null): ChatSummaryState<SupportChatSummary> {
  return {
    kind: "ready",
    data: {
      thread:
        unread === null
          ? null
          : { state: "waiting_for_you", unread_count: unread, last_message_at: null },
    },
  };
}

const OFF = { kind: "off" } as const;
const LOADING = { kind: "loading" } as const;
const DISABLED = { kind: "disabled" } as const;
const ERROR = { kind: "error" } as const;

const passthrough = (english: string, values?: Readonly<Record<string, string | number>>) =>
  values
    ? english.replace(/\{(\w+)\}/g, (token, key: string) =>
        values[key] === undefined ? token : String(values[key]),
      )
    : english;

describe("resolveActivityTabUnread", () => {
  it("adds the server's updates and support unread", () => {
    expect(
      resolveActivityTabUnread({ gate: "on", updates: updatesReady(3), support: supportReady(2) }),
    ).toEqual({ count: 5, hasMore: false });
  });

  it("counts a support side with no thread yet as the server's real 0", () => {
    expect(
      resolveActivityTabUnread({ gate: "on", updates: updatesReady(4), support: supportReady(null) }),
    ).toEqual({ count: 4, hasMore: false });
  });

  it("uses the side that is on when the other is switched off", () => {
    expect(
      resolveActivityTabUnread({ gate: "on", updates: updatesReady(2), support: OFF }),
    ).toEqual({ count: 2, hasMore: false });
    expect(
      resolveActivityTabUnread({ gate: "on", updates: DISABLED, support: supportReady(1) }),
    ).toEqual({ count: 1, hasMore: false });
  });

  it("shows nothing while the flag or the market slot is off or still answering", () => {
    for (const gate of ["off", "pending"] as const) {
      expect(
        resolveActivityTabUnread({ gate, updates: updatesReady(3), support: supportReady(2) }),
      ).toBeNull();
    }
  });

  it("never guesses: nothing known, loading or failed gives no badge", () => {
    for (const [updates, support] of [
      [LOADING, LOADING],
      [ERROR, OFF],
      [DISABLED, DISABLED],
      [OFF, OFF],
    ] as const) {
      expect(resolveActivityTabUnread({ gate: "on", updates, support })).toBeNull();
    }
  });

  it("shows nothing when the server says 0", () => {
    expect(
      resolveActivityTabUnread({ gate: "on", updates: updatesReady(0), support: supportReady(0) }),
    ).toBeNull();
  });

  it("carries the server's has_more_unread cap", () => {
    expect(
      resolveActivityTabUnread({ gate: "on", updates: updatesReady(99, true), support: OFF }),
    ).toEqual({ count: 99, hasMore: true });
  });
});

describe("formatActivityTabBadge", () => {
  it("shows 1–9, then 9+", () => {
    for (let count = 1; count <= 9; count += 1) {
      expect(formatActivityTabBadge({ count, hasMore: false })).toBe(String(count));
    }
    expect(formatActivityTabBadge({ count: 10, hasMore: false })).toBe("9+");
    expect(formatActivityTabBadge({ count: 250, hasMore: false })).toBe("9+");
    expect(formatActivityTabBadge({ count: 99, hasMore: true })).toBe("9+");
  });

  it("has no text for 0 or an unknown count", () => {
    expect(formatActivityTabBadge({ count: 0, hasMore: false })).toBeNull();
    expect(formatActivityTabBadge(null)).toBeNull();
  });
});

describe("messageTabAccessibilityLabel", () => {
  it("is plain Message without a badge", () => {
    expect(messageTabAccessibilityLabel(passthrough, null)).toBe("Message");
    expect(messageTabAccessibilityLabel(passthrough, { count: 0, hasMore: false })).toBe(
      "Message",
    );
  });

  it("says the real count, singular for one", () => {
    expect(messageTabAccessibilityLabel(passthrough, { count: 1, hasMore: false })).toBe(
      "Message, 1 unread message",
    );
    expect(messageTabAccessibilityLabel(passthrough, { count: 3, hasMore: false })).toBe(
      "Message, 3 unread messages",
    );
    // The badge caps at 9+; the label does not.
    expect(messageTabAccessibilityLabel(passthrough, { count: 12, hasMore: false })).toBe(
      "Message, 12 unread messages",
    );
  });

  it("reads 99+ past the server cap", () => {
    expect(messageTabAccessibilityLabel(passthrough, { count: 99, hasMore: true })).toBe(
      "Message, 99+ unread messages",
    );
    expect(messageTabAccessibilityLabel(passthrough, { count: 140, hasMore: false })).toBe(
      "Message, 99+ unread messages",
    );
  });

  it("is translated to Thai and Vietnamese with the count kept", () => {
    for (const locale of ["th", "vi"] as const) {
      const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
        translateCopy(english, locale, values);
      const one = messageTabAccessibilityLabel(tc, { count: 1, hasMore: false });
      const many = messageTabAccessibilityLabel(tc, { count: 7, hasMore: false });
      expect(one).not.toBe("Message, 1 unread message");
      expect(one).toContain("1");
      expect(many).not.toBe("Message, 7 unread messages");
      expect(many).toContain("7");
      expect(many).not.toContain("{count}");
    }
  });

  it("pins the reviewed Thai and Vietnamese wording", () => {
    const tcIn =
      (locale: "th" | "vi") =>
      (english: string, values?: Readonly<Record<string, string | number>>) =>
        translateCopy(english, locale, values);
    expect(messageTabAccessibilityLabel(tcIn("th"), null)).toBe("ข้อความ");
    expect(messageTabAccessibilityLabel(tcIn("th"), { count: 1, hasMore: false })).toBe(
      "ข้อความ มีข้อความที่ยังไม่ได้อ่าน 1 ข้อความ",
    );
    expect(messageTabAccessibilityLabel(tcIn("th"), { count: 4, hasMore: false })).toBe(
      "ข้อความ มีข้อความที่ยังไม่ได้อ่าน 4 ข้อความ",
    );
    expect(messageTabAccessibilityLabel(tcIn("vi"), null)).toBe("Tin nhắn");
    expect(messageTabAccessibilityLabel(tcIn("vi"), { count: 1, hasMore: false })).toBe(
      "Tin nhắn, 1 tin nhắn chưa đọc",
    );
    expect(messageTabAccessibilityLabel(tcIn("vi"), { count: 4, hasMore: false })).toBe(
      "Tin nhắn, 4 tin nhắn chưa đọc",
    );
    expect(translateCopy("Message sections", "th")).toBe("ส่วนของข้อความ");
    expect(translateCopy("Message sections", "vi")).toBe("Các mục tin nhắn");
  });
});
