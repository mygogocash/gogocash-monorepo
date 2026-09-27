import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearHeldSupportContext,
  heldSupportContext,
  holdSupportContextForLogin,
} from "@mobile/chat/supportChatContextHandoff";

/*
 * A signed-out member on `/wallet/support?context=<kind>:<id>` goes through
 * login first. The record id never rides in `/login?callbackUrl=` (analytics,
 * PostHog Logs' `url.full`, GA4 and the LINE Login `redirect_uri` all see that
 * URL); the route holds it here and the thread picks it up after login.
 */

const CLAIM = "6512a1b2c3d4e5f6a7b8c9d0";
const KEY = "gogocash.support_chat.held_context";
const NOW = Date.UTC(2026, 8, 27, 12);

function stubSessionStorage(): Map<string, string> {
  const map = new Map<string, string>();
  vi.stubGlobal("window", {
    sessionStorage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    },
  });
  return map;
}

beforeEach(() => {
  clearHeldSupportContext();
});

afterEach(() => {
  clearHeldSupportContext();
  vi.unstubAllGlobals();
});

describe("support context held across a login", () => {
  it("holds a context until it is cleared", () => {
    holdSupportContextForLogin({ type: "missing_order", ref_id: CLAIM }, NOW);
    expect(heldSupportContext(NOW + 1_000)).toEqual({ type: "missing_order", ref_id: CLAIM });
    clearHeldSupportContext();
    expect(heldSupportContext(NOW + 1_000)).toBeNull();
  });

  it("a later signed-out landing without a context replaces it", () => {
    holdSupportContextForLogin({ type: "withdrawal", ref_id: CLAIM }, NOW);
    holdSupportContextForLogin(null, NOW);
    expect(heldSupportContext(NOW)).toBeNull();
  });

  it("expires after 15 minutes", () => {
    holdSupportContextForLogin({ type: "missing_order", ref_id: CLAIM }, NOW);
    expect(heldSupportContext(NOW + 15 * 60_000 - 1)).not.toBeNull();
    expect(heldSupportContext(NOW + 15 * 60_000)).toBeNull();
    expect(heldSupportContext(NOW)).toBeNull();
  });

  it("survives a page reload through this tab's sessionStorage (LINE Login leaves the page)", async () => {
    const storage = stubSessionStorage();
    holdSupportContextForLogin({ type: "missing_order", ref_id: CLAIM }, NOW);
    expect(storage.get(KEY)).toBeTruthy();
    vi.resetModules();
    const reloaded = await import("@mobile/chat/supportChatContextHandoff");
    expect(reloaded.heldSupportContext(NOW + 60_000)).toEqual({ type: "missing_order", ref_id: CLAIM });
    reloaded.clearHeldSupportContext();
    expect(storage.has(KEY)).toBe(false);
  });

  it("ignores a stored value that is not a valid, short-lived context", async () => {
    const storage = stubSessionStorage();
    vi.resetModules();
    const fresh = await import("@mobile/chat/supportChatContextHandoff");
    for (const raw of [
      "not json",
      JSON.stringify({ context: `coupon:${CLAIM}`, expiresAt: NOW + 60_000 }),
      JSON.stringify({ context: `missing_order:${CLAIM}`, expiresAt: "later" }),
      JSON.stringify({ context: `missing_order:${CLAIM}`, expiresAt: NOW + 24 * 3_600_000 }),
    ]) {
      storage.set(KEY, raw);
      expect(fresh.heldSupportContext(NOW)).toBeNull();
    }
  });

  it("works without storage (native, or a blocked sessionStorage)", () => {
    vi.stubGlobal("window", {
      get sessionStorage(): Storage {
        throw new Error("blocked");
      },
    });
    holdSupportContextForLogin({ type: "missing_order", ref_id: CLAIM }, NOW);
    expect(heldSupportContext(NOW)).toEqual({ type: "missing_order", ref_id: CLAIM });
    expect(() => clearHeldSupportContext()).not.toThrow();
  });
});

describe("support context handoff under hostile or repeated input", () => {
  it("never holds an operator object, a non-ObjectId or an unknown kind from the link", async () => {
    const { parseSupportContextParam } = await import("@mobile/chat/supportChatLinks");
    for (const value of [
      { $gt: "" },
      ['{"$gt":""}'],
      `missing_order:{"$gt":""}`,
      `missing_order:${CLAIM}&context=withdrawal:${CLAIM}`,
      `missing_order:${CLAIM}0`,
      `missing_order:${"g".repeat(24)}`,
      `coupon:${CLAIM}`,
      `missing_order:${"a".repeat(10_000)}`,
    ]) {
      holdSupportContextForLogin(parseSupportContextParam(value), NOW);
      expect(heldSupportContext(NOW), JSON.stringify(value).slice(0, 60)).toBeNull();
    }
  });

  it("200 landings in a row hold only the last one, and a stored operator payload is ignored", async () => {
    const storage = stubSessionStorage();
    const ids = Array.from({ length: 200 }, (_, index) => index.toString(16).padStart(24, "0"));
    for (const id of ids) holdSupportContextForLogin({ type: "withdrawal", ref_id: id }, NOW);
    expect(heldSupportContext(NOW)).toEqual({ type: "withdrawal", ref_id: ids.at(-1) });
    expect(storage.size).toBe(1);

    vi.resetModules();
    const fresh = await import("@mobile/chat/supportChatContextHandoff");
    storage.set(KEY, JSON.stringify({ context: { $gt: "" }, expiresAt: NOW + 60_000 }));
    expect(fresh.heldSupportContext(NOW)).toBeNull();
    storage.set(KEY, JSON.stringify({ context: `missing_order:${CLAIM}`, expiresAt: null }));
    expect(fresh.heldSupportContext(NOW)).toBeNull();
  });
});
