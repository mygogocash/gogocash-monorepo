/**
 * #5706 S15: the call budget of the admin's in-page WebMCP tools.
 *
 * A browser agent can call a tool far faster than an operator clicks. Its
 * calls and the operator's page reach the API from the same browser, so they
 * share each route's per-client rate limit; unchecked, agent load would
 * answer the operator's own page with a 429. Each tool may send about 20
 * calls to the API in any 60 seconds, and at most 2 calls run at once across
 * all tools. `toolRoleFloors.test.ts` pins the budget at no more than half of
 * each backing route's rate limit. This budget, and the cap of 2 at once,
 * live in one page load of one tab, so N tabs can have 2N calls running at
 * once. The API holds the minute budget per admin and per route across tabs,
 * page loads and replicas (`WebMcpBudgetGuard`, #5706 L1): this page's 20
 * plus 2 calls of headroom, because the page counts a call when it sends it
 * and the API when it arrives (#5706 review r1 L3). That bounds the calls a
 * minute, not how many run at once (#5706 review r1 L1).
 *
 * The minute counts sends: a call is charged when it gets its slot and goes
 * to the API, not when it is made. A call that must wait for a slot holds a
 * place in its tool's budget, so a tool's calls sent in the last minute plus
 * its calls still waiting never pass 20. Calls start first come, first
 * served, so every call that starts was already counted when it was made, and
 * a backed-up queue can never send more than 20 of a tool's calls in one
 * minute (#5706 review r1 M1).
 *
 * Over budget, a call fails at once with "rate limited, retry after N s" and
 * never reaches the API. N is when the tool's oldest send leaves the minute,
 * or a full minute when none of its calls has gone out yet. A waiting call
 * the agent cancels leaves the queue and gives its place back.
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

type Waiter = { tool: string; begin: () => void };

export function createWebMcpCallLimiter(
  options: { perToolPerMinute?: number; maxAtOnce?: number } = {},
): WebMcpCallLimiter {
  const perTool = options.perToolPerMinute ?? WEBMCP_CALLS_PER_TOOL_PER_MINUTE;
  const maxAtOnce = options.maxAtOnce ?? WEBMCP_MAX_CALLS_AT_ONCE;
  /** When each tool's calls of the last minute were sent. */
  const sent = new Map<string, number[]>();
  /** Calls waiting for a slot, oldest first. */
  const waiting: Waiter[] = [];
  let running = 0;

  /** `tool`'s sends still inside the minute at `now`, oldest first. */
  function recentSends(tool: string, now: number): number[] {
    // A time ahead of the clock (the clock was set back) is dropped rather
    // than holding the tool for as long as the clock moved.
    const recent = (sent.get(tool) ?? []).filter(
      (at) => at <= now && now - at < WINDOW_MS,
    );
    sent.set(tool, recent);
    return recent;
  }

  /** Throws with the wait when `tool` has no room for another call. */
  function admit(tool: string): void {
    const now = Date.now();
    const recent = recentSends(tool, now);
    const queued = waiting.filter((waiter) => waiter.tool === tool).length;
    if (recent.length + queued < perTool) return;
    // Waiting calls only become sends, which stay in the minute for a full
    // minute, so room opens when the oldest send leaves it.
    const waitMs = recent.length > 0 ? recent[0] + WINDOW_MS - now : WINDOW_MS;
    const seconds = Math.max(1, Math.ceil(waitMs / 1000));
    throw new Error(`rate limited, retry after ${seconds} s`);
  }

  /** Charges `tool` for a call that is going to the API now. */
  function charge(tool: string): void {
    const now = Date.now();
    recentSends(tool, now).push(now);
  }

  function takeSlot(tool: string, signal: AbortSignal | undefined) {
    if (running < maxAtOnce) {
      running += 1;
      charge(tool);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const at = waiting.indexOf(waiter);
        if (at !== -1) waiting.splice(at, 1);
        reject(signal?.reason);
      };
      // The slot passes straight from the call that ended to this one.
      const waiter: Waiter = {
        tool,
        begin: () => {
          signal?.removeEventListener("abort", onAbort);
          running += 1;
          charge(tool);
          resolve();
        },
      };
      waiting.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  function freeSlot(): void {
    running -= 1;
    waiting.shift()?.begin();
  }

  return {
    async run(tool, call, signal) {
      signal?.throwIfAborted();
      admit(tool);
      await takeSlot(tool, signal);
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
