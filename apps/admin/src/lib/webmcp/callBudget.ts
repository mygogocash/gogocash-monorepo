/**
 * #5706 S15: the call budget of the admin's in-page WebMCP tools.
 *
 * A browser agent can call a tool far faster than an operator clicks. Its
 * calls and the operator's page reach the API from the same browser, so they
 * share each route's per-client rate limit; unchecked, agent load would
 * answer the operator's own page with a 429. Each tool may start about 20
 * calls in any 60 seconds, and at most 2 calls run at once across all tools.
 * `toolRoleFloors.test.ts` pins the budget at no more than half of each
 * backing route's rate limit.
 *
 * Over budget, a call fails at once with "rate limited, retry after N s",
 * where N is when the tool's oldest call in the minute leaves it, and never
 * reaches the API. A third call at once waits its turn (first come, first
 * served) until a running call ends or the agent cancels it.
 */
export const WEBMCP_CALLS_PER_TOOL_PER_MINUTE = 20;
export const WEBMCP_MAX_CALLS_AT_ONCE = 2;

const WINDOW_MS = 60_000;

export type WebMcpCallLimiter = {
  /**
   * Runs `call` for `tool` within the budget. A call cancelled through
   * `signal`, before it starts, rejects with the signal's reason and never
   * runs.
   */
  run<T>(
    tool: string,
    call: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
};

export function createWebMcpCallLimiter(
  options: { perToolPerMinute?: number; maxAtOnce?: number } = {},
): WebMcpCallLimiter {
  const perTool = options.perToolPerMinute ?? WEBMCP_CALLS_PER_TOOL_PER_MINUTE;
  const maxAtOnce = options.maxAtOnce ?? WEBMCP_MAX_CALLS_AT_ONCE;
  /** When each tool's calls of the last minute were let through. */
  const started = new Map<string, number[]>();
  const waiting: Array<() => void> = [];
  let running = 0;

  /** Spends one of `tool`'s calls, or throws with the wait. */
  function spend(tool: string): void {
    const now = Date.now();
    // A time ahead of the clock (the clock was set back) is dropped rather
    // than holding the tool for as long as the clock moved.
    const recent = (started.get(tool) ?? []).filter(
      (at) => at <= now && now - at < WINDOW_MS,
    );
    if (recent.length >= perTool) {
      started.set(tool, recent);
      const seconds = Math.max(
        1,
        Math.ceil((recent[0] + WINDOW_MS - now) / 1000),
      );
      throw new Error(`rate limited, retry after ${seconds} s`);
    }
    recent.push(now);
    started.set(tool, recent);
  }

  function takeSlot(signal: AbortSignal | undefined): Promise<void> {
    if (running < maxAtOnce) {
      running += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const at = waiting.indexOf(begin);
        if (at !== -1) waiting.splice(at, 1);
        reject(signal?.reason);
      };
      // The slot passes straight from the call that ended to this one.
      const begin = () => {
        signal?.removeEventListener("abort", onAbort);
        running += 1;
        resolve();
      };
      waiting.push(begin);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  function freeSlot(): void {
    running -= 1;
    waiting.shift()?.();
  }

  return {
    async run(tool, call, signal) {
      signal?.throwIfAborted();
      spend(tool);
      await takeSlot(signal);
      try {
        return await call();
      } finally {
        freeSlot();
      }
    },
  };
}

/**
 * One budget for the page, shared by every registration: tools withdrawn
 * and offered again (a role change, a remount) keep the calls already spent.
 */
export const sharedWebMcpCallLimiter = createWebMcpCallLimiter();
