import { CHAT_ENTRY_POINTS } from "@gogocash/analytics-schema";
import type { SupportChatMemberMessage } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { buildProtectedLoginRedirect, sanitizeCallbackPath } from "@mobile/auth/routeGuard";
import { buildLineLoginCallbackUrl } from "@mobile/auth/lineLogin";
import type { SupportOutboxEntry } from "@mobile/chat/supportChatResource";
import {
  chatReturnPath,
  parseSupportContextParam,
  resolveSupportChatEntryEnabled,
  shouldAttachLinkedContext,
  supportChatHref,
  supportContextFor,
  supportContextForWalletRow,
} from "@mobile/chat/supportChatLinks";
import { resolveChatEntryPoint } from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/*
 * S13 — contextual entries into the support thread and the LINE landing
 * (in-app support chat plan §8.2, §10.1, §15).
 */

const CLAIM = "6512a1b2c3d4e5f6a7b8c9d0";
const WITHDRAWAL = "7a12a1b2c3d4e5f6a7b8c9d1";

/** What the login screen does with `?callbackUrl=` (CustomerAuthScreen.resolvePostLoginPath). */
function afterLogin(redirect: string | null): string {
  const callback = new URL(`https://app.gogocash.co${redirect ?? ""}`).searchParams.get("callbackUrl");
  return sanitizeCallbackPath(callback);
}

function srcOf(path: string): string | null {
  return new URL(`https://app.gogocash.co${path}`).searchParams.get("src");
}

describe("context links", () => {
  it("parses missing_order and withdrawal contexts, lower-casing the ObjectId", () => {
    expect(parseSupportContextParam(`missing_order:${CLAIM.toUpperCase()}`)).toEqual({
      type: "missing_order",
      ref_id: CLAIM,
    });
    expect(parseSupportContextParam([`withdrawal:${WITHDRAWAL}`, "missing_order:x"])).toEqual({
      type: "withdrawal",
      ref_id: WITHDRAWAL,
    });
  });

  it.each([
    undefined,
    "",
    CLAIM,
    `coupon:${CLAIM}`,
    `missing_order:${CLAIM.slice(1)}`,
    `missing_order:${CLAIM}0`,
    `missing_order:${CLAIM}&src=line_ack`,
    "missing_order:../../admin",
    `missing_order: ${CLAIM}`,
  ])("refuses %s", (value) => {
    expect(parseSupportContextParam(value)).toBeNull();
  });

  it("builds entry links with a mapped src and an optional context", () => {
    expect(supportChatHref({ src: "me_row" })).toBe("/wallet/support?src=me_row");
    expect(supportChatHref({ src: "faqs_footer" })).toBe("/wallet/support?src=faqs_footer");
    expect(
      supportChatHref({
        src: "missing_order_detail",
        context: supportContextFor("missing_order", CLAIM),
      }),
    ).toBe(`/wallet/support?src=missing_order_detail&context=missing_order:${CLAIM}`);
  });

  it("only an ObjectId record becomes a context; a withdrawal row carries wd-<ObjectId>", () => {
    expect(supportContextFor("missing_order", "not-an-id")).toBeNull();
    expect(supportContextFor("missing_order", null)).toBeNull();
    expect(supportContextForWalletRow({ id: `wd-${WITHDRAWAL}`, kind: "withdraw" })).toEqual({
      type: "withdrawal",
      ref_id: WITHDRAWAL,
    });
    // An index fallback (`wd-3`) or an earn row has no withdrawal to talk about.
    expect(supportContextForWalletRow({ id: "wd-3", kind: "withdraw" })).toBeNull();
    expect(supportContextForWalletRow({ id: `conv-${WITHDRAWAL}`, kind: "earn" })).toBeNull();
  });
});

describe("LINE landing survives the login round trip", () => {
  it("a logged-out /wallet/support?src=line_rich_menu returns to the thread, reporting line_rich_menu", () => {
    const redirect = buildProtectedLoginRedirect(
      chatReturnPath("/wallet/support", { src: "line_rich_menu" }),
    );
    expect(redirect).toBe("/login?callbackUrl=%2Fwallet%2Fsupport%3Fsrc%3Dline_rich_menu");
    const destination = afterLogin(redirect);
    expect(destination).toBe("/wallet/support?src=line_rich_menu");
    expect(resolveChatEntryPoint(srcOf(destination), "deep_link")).toBe("line_rich_menu");
  });

  it("the LINE Login handoff keeps the same callback", () => {
    const redirect = buildProtectedLoginRedirect(
      chatReturnPath("/wallet/support", { src: "line_greeting" }),
    );
    const handoff = new URL(buildLineLoginCallbackUrl(`https://app.gogocash.co${redirect}`));
    expect(handoff.searchParams.get("callbackUrl")).toBe("/wallet/support?src=line_greeting");
  });

  it("a context link's record id never rides in the login URL (the route holds it instead)", () => {
    const redirect = buildProtectedLoginRedirect(
      chatReturnPath("/wallet/support", {
        context: `MISSING_ORDER:${CLAIM.toUpperCase()}`,
        src: "missing_order_detail",
      }),
    );
    expect(redirect).toBe("/login?callbackUrl=%2Fwallet%2Fsupport%3Fsrc%3Dmissing_order_detail");
    expect(afterLogin(redirect)).toBe("/wallet/support?src=missing_order_detail");
    // Nor in the LINE Login handoff, or any callback built from a crafted link.
    const handoff = buildLineLoginCallbackUrl(
      `https://app.gogocash.co/login?callbackUrl=${encodeURIComponent(
        `/wallet/support?src=line_ack&context=withdrawal:${WITHDRAWAL}`,
      )}`,
    );
    expect(handoff).not.toContain(WITHDRAWAL);
    expect(sanitizeCallbackPath(`/wallet/support?context=missing_order:${CLAIM}`)).toBe("/wallet/support");
  });

  it("/wallet?tab=messages keeps the segment and a mapped src", () => {
    expect(afterLogin(buildProtectedLoginRedirect(chatReturnPath("/wallet", { tab: "messages", src: "line_ack" })))).toBe(
      "/wallet?tab=messages&src=line_ack",
    );
    expect(chatReturnPath("/wallet", { tab: "activity" })).toBe("/wallet");
    // Plain /wallet is unchanged.
    expect(buildProtectedLoginRedirect(chatReturnPath("/wallet", {}))).toBe("/login?callbackUrl=%2Fwallet");
  });

  it("drops everything outside the allowlist: raw src values, other params, bad contexts", () => {
    expect(sanitizeCallbackPath("/wallet/support?src=evil_campaign&token=secret&context=coupon:1")).toBe(
      "/wallet/support",
    );
    expect(sanitizeCallbackPath("/wallet/support?src=line_rich_menu%26token%3Dsecret")).toBe(
      "/wallet/support",
    );
    expect(sanitizeCallbackPath("/wallet/support?src=line_profile&src=me_row")).toBe(
      "/wallet/support?src=line_profile",
    );
    expect(sanitizeCallbackPath("/wallet/support/?context=%E0%A4%A&src=line_ack#frag")).toBe(
      "/wallet/support?src=line_ack",
    );
    expect(sanitizeCallbackPath("/wallet?src=line_ack&tab=messages&focus=abc")).toBe(
      "/wallet?tab=messages&src=line_ack",
    );
  });

  it("keeps the query only on the chat routes, and stays idempotent", () => {
    expect(sanitizeCallbackPath("/profile?src=me_row")).toBe("/profile");
    expect(sanitizeCallbackPath("/wallet/updates?focus=6512a1b2c3d4e5f6a7b8c9d0")).toBe("/wallet/updates");
    expect(sanitizeCallbackPath("/shop/abc?utm=ignored")).toBe("/shop/abc");
    const once = sanitizeCallbackPath(`/wallet/support?context=withdrawal:${WITHDRAWAL}&src=push`);
    expect(sanitizeCallbackPath(once)).toBe(once);
  });

  it("an unsafe value is still refused whole", () => {
    for (const unsafe of [
      "/wallet/support?src=https://evil.example",
      "//evil.example/wallet/support?src=line_ack",
      "/wallet/support?src=line_ack\nX-Header: injected",
    ]) {
      expect(sanitizeCallbackPath(unsafe), unsafe).toBe("/");
    }
  });
});

describe("?src= → entry_point", () => {
  it("every enum value maps to itself; anything else falls back, never the raw string", () => {
    for (const value of CHAT_ENTRY_POINTS) {
      expect(resolveChatEntryPoint(value, "deep_link")).toBe(value);
    }
    expect(resolveChatEntryPoint("line_rich_menu_v2", "deep_link")).toBe("deep_link");
    expect(resolveChatEntryPoint(["line_greeting", "me_row"], "deep_link")).toBe("line_greeting");
    expect(resolveChatEntryPoint(undefined, "deep_link")).toBe("deep_link");
  });
});

describe("entry gate", () => {
  it("shows entries only in v2, with the flag on and the market slot live", () => {
    const on = { shellVariant: "v2", flagEnabled: true, feature: "live" } as const;
    expect(resolveSupportChatEntryEnabled(on)).toBe(true);
    expect(resolveSupportChatEntryEnabled({ ...on, shellVariant: "legacy" })).toBe(false);
    expect(resolveSupportChatEntryEnabled({ ...on, flagEnabled: false })).toBe(false);
    expect(resolveSupportChatEntryEnabled({ ...on, feature: "hidden" })).toBe(false);
    // Not answered yet: the compiled default (hidden), never a flash.
    expect(resolveSupportChatEntryEnabled({ ...on, feature: undefined })).toBe(false);
  });
});

describe("attaching a linked context", () => {
  const target = { type: "missing_order", ref_id: CLAIM } as const;
  const contextMessage = (refId: string, id = "c1"): SupportChatMemberMessage => ({
    id,
    author: "me",
    kind: "context",
    created_at: "2026-09-27T03:00:00.000Z",
    delivery: "sent",
    context: { type: "missing_order", ref_id: refId, snapshot: null },
  });
  const outboxEntry = (refId: string): SupportOutboxEntry => ({
    clientMessageId: "k1",
    payload: { kind: "context", context: { type: "missing_order", ref_id: refId } },
    status: "queued",
    attempts: 0,
    createdAt: 0,
    errorCode: null,
  });

  it("attaches on an empty or closed thread, or when the newest card is about something else", () => {
    expect(shouldAttachLinkedContext({ items: [], outbox: [], state: null, target })).toBe(true);
    expect(
      shouldAttachLinkedContext({ items: [contextMessage(CLAIM)], outbox: [], state: "closed", target }),
    ).toBe(true);
    expect(
      shouldAttachLinkedContext({
        items: [contextMessage(CLAIM, "c1"), contextMessage(WITHDRAWAL, "c2")],
        outbox: [],
        state: "self_serve",
        target,
      }),
    ).toBe(true);
  });

  it("does not attach the same card twice: already newest on an open thread, or waiting to send", () => {
    expect(
      shouldAttachLinkedContext({
        items: [contextMessage(CLAIM.toUpperCase())],
        outbox: [],
        state: "with_team",
        target,
      }),
    ).toBe(false);
    expect(
      shouldAttachLinkedContext({ items: [], outbox: [outboxEntry(CLAIM)], state: null, target }),
    ).toBe(false);
  });
});
