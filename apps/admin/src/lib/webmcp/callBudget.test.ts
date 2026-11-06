/**
 * #5706 S15: the in-page WebMCP tools spend a budget of about 20 calls a
 * minute per tool, with at most 2 calls at once across all tools, so an agent
 * cannot use up the operator's own API rate limits. Fake timers drive the
 * minute.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  WEBMCP_CALLS_PER_TOOL_PER_MINUTE,
  WEBMCP_MAX_CALLS_AT_ONCE,
  createWebMcpCallLimiter,
} from "./callBudget";

const T0 = new Date("2026-11-07T05:00:00.000Z");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets queued promise callbacks run without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("WebMCP call budget (#5706 S15)", () => {
  it("is about 20 calls a minute per tool, and 2 at once", () => {
    expect(WEBMCP_CALLS_PER_TOOL_PER_MINUTE).toBe(20);
    expect(WEBMCP_MAX_CALLS_AT_ONCE).toBe(2);
  });

  it("lets 20 calls of a tool through in a minute; the 21st fails with the wait and never reaches the API", async () => {
    const limiter = createWebMcpCallLimiter();
    const api = vi.fn(async () => "ok");

    for (let call = 1; call <= 20; call += 1) {
      await expect(limiter.run("list_offers", api)).resolves.toBe("ok");
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(api).toHaveBeenCalledTimes(20);

    // 20 s after the first call: it leaves the minute in 40 s.
    await expect(limiter.run("list_offers", api)).rejects.toThrow(
      /^rate limited, retry after 40 s$/,
    );
    expect(api).toHaveBeenCalledTimes(20);
  });

  it("counts the wait down and frees a call when the oldest leaves the minute", async () => {
    const limiter = createWebMcpCallLimiter();
    const api = vi.fn(async () => "ok");
    for (let call = 1; call <= 20; call += 1) {
      await limiter.run("search_users", api);
    }

    await vi.advanceTimersByTimeAsync(45_000);
    await expect(limiter.run("search_users", api)).rejects.toThrow(
      "rate limited, retry after 15 s",
    );
    await vi.advanceTimersByTimeAsync(14_500);
    await expect(limiter.run("search_users", api)).rejects.toThrow(
      "rate limited, retry after 1 s",
    );
    expect(api).toHaveBeenCalledTimes(20);

    await vi.advanceTimersByTimeAsync(500);
    await expect(limiter.run("search_users", api)).resolves.toBe("ok");
    expect(api).toHaveBeenCalledTimes(21);
  });

  it("keeps a budget per tool: a spent tool does not hold up another", async () => {
    const limiter = createWebMcpCallLimiter();
    const api = vi.fn(async () => "ok");
    for (let call = 1; call <= 20; call += 1) {
      await limiter.run("list_offers", api);
    }
    await expect(limiter.run("list_offers", api)).rejects.toThrow(
      /rate limited/,
    );

    await expect(limiter.run("get_offer", api)).resolves.toBe("ok");
    expect(api).toHaveBeenCalledTimes(21);
  });

  it("runs at most 2 calls at once across tools; the next starts when one ends, first come first served", async () => {
    const limiter = createWebMcpCallLimiter();
    const started: string[] = [];
    const calls = new Map<string, ReturnType<typeof deferred<string>>>();
    const start = (tool: string) =>
      limiter.run(tool, () => {
        started.push(tool);
        const call = deferred<string>();
        calls.set(tool, call);
        return call.promise;
      });

    const first = start("list_offers");
    const second = start("get_offer");
    const third = start("search_users");
    const fourth = start("list_banners");
    await settle();
    expect(started).toEqual(["list_offers", "get_offer"]);

    calls.get("list_offers")!.resolve("offers");
    await expect(first).resolves.toBe("offers");
    await settle();
    expect(started).toEqual(["list_offers", "get_offer", "search_users"]);

    // A failed call frees its slot too.
    calls.get("get_offer")!.reject(new Error("API 500"));
    await expect(second).rejects.toThrow("API 500");
    await settle();
    expect(started).toEqual([
      "list_offers",
      "get_offer",
      "search_users",
      "list_banners",
    ]);

    calls.get("search_users")!.resolve("users");
    calls.get("list_banners")!.resolve("banners");
    await expect(third).resolves.toBe("users");
    await expect(fourth).resolves.toBe("banners");
  });

  it("drops a waiting call the agent cancels: it never starts and holds no slot", async () => {
    const limiter = createWebMcpCallLimiter();
    const started: string[] = [];
    const calls = new Map<string, ReturnType<typeof deferred<string>>>();
    const start = (tool: string, signal?: AbortSignal) =>
      limiter.run(
        tool,
        () => {
          started.push(tool);
          const call = deferred<string>();
          calls.set(tool, call);
          return call.promise;
        },
        signal,
      );

    const first = start("list_offers");
    void start("get_offer");
    const cancel = new AbortController();
    const cancelled = start("search_users", cancel.signal);
    const after = start("list_banners");
    await settle();

    cancel.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });

    calls.get("list_offers")!.resolve("offers");
    await expect(first).resolves.toBe("offers");
    await settle();
    expect(started).toEqual(["list_offers", "get_offer", "list_banners"]);

    calls.get("get_offer")!.resolve("offer");
    calls.get("list_banners")!.resolve("banners");
    await expect(after).resolves.toBe("banners");
  });

  it("refuses a call cancelled before it was made, without spending budget", async () => {
    const limiter = createWebMcpCallLimiter({ perToolPerMinute: 1 });
    const api = vi.fn(async () => "ok");
    const cancel = new AbortController();
    cancel.abort();

    await expect(
      limiter.run("list_quests", api, cancel.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(api).not.toHaveBeenCalled();

    await expect(limiter.run("list_quests", api)).resolves.toBe("ok");
  });
});
