import type { SupportChatMemberMessage } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import type { SupportOutboxEntry } from "@mobile/chat/supportChatResource";
import {
  buildSupportThreadRows,
  resolveComposerState,
  reuseUnchangedRows,
  supportDayLabel,
  supportIncomingSince,
  supportTextLinks,
  unreadDividerMessageId,
  type SupportThreadRow,
} from "@mobile/screens/v2/activity/support/supportThreadModel";

/*
 * Stress for the support thread's pure view model: large threads, row
 * identity across rebuilds, Bangkok day and grouping boundaries, the 2000
 * character cap in Thai and emoji, and hostile link text.
 */

// 2026-09-27 10:00 in Bangkok.
const NOW = Date.parse("2026-09-27T03:00:00.000Z");
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function msg(overrides: Partial<SupportChatMemberMessage> & { id: string }): SupportChatMemberMessage {
  return {
    author: "support",
    kind: "text",
    body: "Hello",
    created_at: at(0),
    delivery: "sent",
    ...overrides,
  };
}

function outboxEntry(index: number): SupportOutboxEntry {
  return {
    clientMessageId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    payload: { kind: "text", body: `queued ${index}` },
    status: "queued",
    attempts: 0,
    createdAt: NOW + index,
    errorCode: null,
  };
}

/** `count` messages alternating sides, a minute apart, the newest `NOW`. */
function thread(count: number): SupportChatMemberMessage[] {
  return Array.from({ length: count }, (_, index) =>
    msg({
      id: `m${String(index).padStart(5, "0")}`,
      author: index % 2 === 0 ? "support" : "me",
      body: index % 10 === 0 ? `See https://app.gogocash.co/wallet?n=${index}` : `Message ${index}`,
      created_at: at(-(count - 1 - index) * MIN),
      delivery: index % 2 === 0 ? "sent" : "seen",
    }),
  );
}

function rows(items: readonly SupportChatMemberMessage[], outbox: readonly SupportOutboxEntry[] = []) {
  return buildSupportThreadRows({ items, outbox, unreadBeforeId: null, nowMs: NOW, locale: "en" });
}

describe("thread rows at scale", () => {
  it("builds 1000 messages plus 50 queued sends in linear time", () => {
    const items = thread(1000);
    const outbox = Array.from({ length: 50 }, (_, index) => outboxEntry(index));
    const started = performance.now();
    const built = rows(items, outbox);
    const elapsed = performance.now() - started;
    expect(built.filter((row) => row.kind === "bubble")).toHaveLength(1050);
    expect(new Set(built.map((row) => row.key)).size).toBe(built.length);
    // Linear work is a few ms here; a generous ceiling for a loaded CI box.
    expect(elapsed).toBeLessThan(1_000);
  });

  it("the whole thread rebuilt unchanged keeps the previous rows array (nothing re-renders)", () => {
    const items = thread(1000);
    const first = rows(items);
    const started = performance.now();
    const again = reuseUnchangedRows(first, rows([...items]));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(again).toBe(first);
  });

  it("a new reply keeps every earlier row's object and adds only the new one", () => {
    const items = thread(200);
    const before = rows(items);
    const next = reuseUnchangedRows(
      before,
      rows([...items, msg({ id: "reply", body: "We're on it", created_at: at(MIN) })]),
    );
    expect(next).not.toBe(before);
    expect(next.slice(0, before.length).every((row, index) => row === before[index])).toBe(true);
    expect(next.at(-1)).toMatchObject({ key: "reply", kind: "bubble" });
  });

  it("moving Seen to a newer message changes exactly the two rows involved", () => {
    const items = thread(20).map((message) =>
      message.author === "me" ? { ...message, delivery: "sent" as const } : message,
    );
    const seenAt = (id: string) =>
      items.map((message) => (message.id === id ? { ...message, delivery: "seen" as const } : message));
    const before = rows(seenAt("m00017"));
    const after = reuseUnchangedRows(before, rows(seenAt("m00019")));
    const changed = after.filter((row, index) => row !== before[index]).map((row) => row.key);
    expect(changed.sort()).toEqual(["m00017", "m00019"]);
  });

  it("a queued send that fails changes its own row, plus the one it holds back", () => {
    const items = thread(10);
    const queued = [outboxEntry(1), outboxEntry(2)];
    const before = rows(items, queued);
    const changedWith = (errorCode: "MESSAGE_TOO_LONG" | "SERVER_ERROR") => {
      const failed = [{ ...queued[0]!, status: "failed" as const, errorCode }, queued[1]!];
      const after = reuseUnchangedRows(before, rows(items, failed));
      return after.filter((row, index) => row !== before[index]).map((row) => row.key);
    };
    const [first, second] = queued.map((entry) => `outbox-${entry.clientMessageId}`);
    // Refused on its own merits: the next message still goes.
    expect(changedWith("MESSAGE_TOO_LONG")).toEqual([first]);
    // A server fault holds the queue: the next one now reads "Waiting to send".
    expect(changedWith("SERVER_ERROR")).toEqual([first, second]);
  });

  it("never reuses a row whose links or text changed under the same key", () => {
    const before = rows([msg({ id: "x", body: "Visit https://app.gogocash.co/wallet" })]);
    const after = reuseUnchangedRows(before, rows([msg({ id: "x", body: "Visit https://app.gogocash.co/coupons" })]));
    const bubble = after.find((row): row is Extract<SupportThreadRow, { kind: "bubble" }> => row.kind === "bubble");
    expect(bubble?.links.map((link) => link.inAppPath)).toEqual(["/coupons"]);
    expect(after).not.toBe(before);
  });
});

describe("Bangkok days and grouping at the boundaries", () => {
  it("23:59:59.999 and 00:00 Bangkok fall on different days", () => {
    const lastOfYesterday = Date.parse("2026-09-26T16:59:59.999Z");
    const firstOfToday = Date.parse("2026-09-26T17:00:00.000Z");
    expect(supportDayLabel(lastOfYesterday, NOW, "en")).toEqual({ kind: "yesterday" });
    expect(supportDayLabel(firstOfToday, NOW, "en")).toEqual({ kind: "today" });
    // "Now" exactly at Bangkok midnight: a message a millisecond earlier is yesterday.
    expect(supportDayLabel(firstOfToday - 1, firstOfToday, "en")).toEqual({ kind: "yesterday" });
    const built = rows([
      msg({ id: "a", created_at: new Date(lastOfYesterday).toISOString() }),
      msg({ id: "b", created_at: new Date(firstOfToday).toISOString() }),
    ]);
    expect(built.map((row) => row.kind)).toEqual(["date", "bubble", "date", "bubble"]);
  });

  it("a run stays grouped at exactly 5 minutes and splits a millisecond later", () => {
    const built = rows([
      msg({ id: "a", created_at: at(0) }),
      msg({ id: "b", created_at: at(5 * MIN) }),
      msg({ id: "c", created_at: at(10 * MIN + 1) }),
    ]);
    const starts = built.flatMap((row) => (row.kind === "bubble" ? [row.groupStart] : []));
    expect(starts).toEqual([true, false, true]);
  });
});

describe("the 2000-character cap in Thai and emoji", () => {
  it("counts code points after trimming, at 1799/1800/2000/2001", () => {
    const thai = (count: number) => "ก".repeat(count);
    expect(resolveComposerState(thai(1799)).showCounter).toBe(false);
    expect(resolveComposerState(thai(1800)).showCounter).toBe(true);
    expect(resolveComposerState(thai(2000))).toMatchObject({ length: 2000, canSend: true, tooLong: false });
    expect(resolveComposerState(thai(2001))).toMatchObject({ length: 2001, canSend: false, tooLong: true });
    // Surrogate pairs are one each (the API counts `Array.from(text).length` too).
    expect(resolveComposerState("😀".repeat(2000))).toMatchObject({ length: 2000, canSend: true });
    expect(resolveComposerState("😀".repeat(2001))).toMatchObject({ tooLong: true });
    // Thai combining marks and ZWJ sequences count per code point, as the API does.
    expect(resolveComposerState("กี้").length).toBe(3);
    expect(resolveComposerState("👨‍👩‍👧").length).toBe(5);
    expect(resolveComposerState(`  \n${thai(2000)}\n  `).canSend).toBe(true);
  });
});

describe("links in staff text under hostile input", () => {
  it("links only https gogocash.co hosts, whatever surrounds them", () => {
    const hostile = [
      "https://app.gogocash.co.evil.com/wallet",
      "https://evil.com/?next=https://app.gogocash.co/wallet",
      "https://app.gogocash.co@evil.com/",
      "https://user:pass@app.gogocash.co/",
      "https://app.gogocash.co:8443/",
      "http://app.gogocash.co/",
      "javascript:alert(1)//https://app.gogocash.co/",
      "https://evil.com\\@app.gogocash.co",
      "https://evilgogocash.co/",
    ];
    for (const text of hostile) {
      const links = supportTextLinks(text);
      for (const link of links) expect(link.domain).toMatch(/(^|\.)gogocash\.co$/);
      expect(links.every((link) => !link.url.includes("evil"))).toBe(true);
    }
  });

  it("offers at most three links from a flood and stays fast on a huge message", () => {
    const flood = Array.from({ length: 500 }, (_, index) => `https://app.gogocash.co/p${index}`).join(" ");
    expect(supportTextLinks(flood)).toHaveLength(3);
    const huge = `${"a".repeat(200_000)} https://app.gogocash.co/wallet`;
    const started = performance.now();
    expect(supportTextLinks(huge).map((link) => link.inAppPath)).toEqual(["/wallet"]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("a Thai word written straight after a link is not part of it", () => {
    // Thai has no spaces between words, so a polite particle often touches the link.
    expect(supportTextLinks("ดูได้ที่ https://app.gogocash.co/couponsค่ะ").map((link) => link.inAppPath)).toEqual([
      "/coupons",
    ]);
    expect(supportTextLinks("อ่านที่https://help.gogocash.co/faq/withdrawนะคะ").map((link) => link.url)).toEqual([
      "https://help.gogocash.co/faq/withdraw",
    ]);
    expect(supportTextLinks("ลิงก์ https://app.gogocash.co/wallet?tab=messages。").map((link) => link.inAppPath)).toEqual([
      "/wallet?tab=messages",
    ]);
  });
});

describe("replies and the unread bar under odd input", () => {
  it("an unread count larger than the thread puts the bar before the first reply", () => {
    const items = [
      msg({ id: "me1", author: "me" }),
      msg({ id: "r1", created_at: at(MIN) }),
      msg({ id: "csat", author: "system", kind: "csat_prompt", created_at: at(2 * MIN) }),
      msg({ id: "r2", created_at: at(3 * MIN) }),
    ];
    expect(unreadDividerMessageId(items, 999)).toBe("r1");
    expect(unreadDividerMessageId(items, 0)).toBeNull();
    expect(unreadDividerMessageId(items, -3)).toBeNull();
    expect(unreadDividerMessageId([], 5)).toBeNull();
  });

  it("a previous reply no longer loaded counts only the newest one, never a guess", () => {
    const items = thread(50);
    expect(supportIncomingSince(items, "gone")).toEqual([items[48]]);
    expect(supportIncomingSince([], "gone")).toEqual([]);
  });
});
