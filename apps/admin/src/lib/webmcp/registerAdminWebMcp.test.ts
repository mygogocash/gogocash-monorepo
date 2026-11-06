import {
  AdminMcpApiError,
  ADMIN_WEB_READ_TOOLS,
  type AdminMcpClient,
} from "@gogocash/admin-mcp/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWebMcpCallLimiter } from "./callBudget";
import {
  registerAdminWebMcpTools,
  type ModelContextLike,
  type ModelContextToolLike,
} from "./registerAdminWebMcp";

function fakeModelContext(options: { failFor?: string } = {}) {
  const tools = new Map<
    string,
    { tool: ModelContextToolLike; signal?: AbortSignal }
  >();
  const context: ModelContextLike = {
    registerTool: vi.fn(async (tool, registerOptions) => {
      if (tool.name === options.failFor) {
        throw new DOMException("duplicate", "InvalidStateError");
      }
      tools.set(tool.name, { tool, signal: registerOptions?.signal });
    }),
  };
  return { context, tools };
}

function client(
  handler: (path: string) => Promise<unknown>,
): AdminMcpClient & { paths: string[]; signals: Array<AbortSignal | null> } {
  const paths: string[] = [];
  const signals: Array<AbortSignal | null> = [];
  return {
    paths,
    signals,
    request: (async (path: string, init?: RequestInit) => {
      paths.push(path);
      signals.push(init?.signal ?? null);
      return handler(path);
    }) as AdminMcpClient["request"],
  };
}

const executeOptions = () => ({ signal: new AbortController().signal });

describe("registerAdminWebMcpTools", () => {
  it("registers every admin read tool, read-only, under one signal", async () => {
    const { context, tools } = fakeModelContext();
    const controller = new AbortController();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(async () => ({})),
      signal: controller.signal,
      tools: ADMIN_WEB_READ_TOOLS,
    });

    expect(registered).toEqual([...ADMIN_WEB_READ_TOOLS]);
    expect([...tools.keys()]).toEqual([...ADMIN_WEB_READ_TOOLS]);
    for (const { tool, signal } of tools.values()) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.inputSchema).toMatchObject({ type: "object" });
      expect(signal).toBe(controller.signal);
    }
    expect(tools.has("approve_offer")).toBe(false);
    expect(tools.has("ping")).toBe(false);
  });

  it("returns redacted data from the shared Admin MCP handlers", async () => {
    const { context, tools } = fakeModelContext();
    const api = client(async () => ({
      total: 1,
      data: [
        {
          _id: "507f1f77bcf86cd799439011",
          email: "member@example.com",
          phone: "+66123456789",
        },
      ],
    }));
    await registerAdminWebMcpTools({
      modelContext: context,
      client: api,
      signal: new AbortController().signal,
      tools: ADMIN_WEB_READ_TOOLS,
    });

    const result = await tools
      .get("search_users")!
      .tool.execute({ search: "member" }, executeOptions());

    expect(api.paths).toEqual(["/user?page=1&search=member"]);
    expect(JSON.stringify(result)).not.toContain("member@example.com");
    expect(JSON.stringify(result)).not.toContain("+66123456789");
  });

  it("hands the agent's cancel signal to the API request", async () => {
    const { context, tools } = fakeModelContext();
    const api = client(async () => ({}));
    await registerAdminWebMcpTools({
      modelContext: context,
      client: api,
      signal: new AbortController().signal,
      tools: ADMIN_WEB_READ_TOOLS,
    });
    const call = new AbortController();

    await tools.get("admin_whoami")!.tool.execute({}, { signal: call.signal });

    expect(api.signals).toEqual([call.signal]);
  });

  it("surfaces an API failure as a short error", async () => {
    const { context, tools } = fakeModelContext();
    await registerAdminWebMcpTools({
      modelContext: context,
      client: client(async () => {
        throw new AdminMcpApiError(403, "Forbidden: internal detail");
      }),
      signal: new AbortController().signal,
      tools: ADMIN_WEB_READ_TOOLS,
    });

    await expect(
      tools.get("list_withdrawals")!.tool.execute({}, executeOptions()),
    ).rejects.toThrow(/^API 403$/);
  });

  it("keeps registering the rest when the browser refuses one tool", async () => {
    const { context, tools } = fakeModelContext({ failFor: "list_offers" });

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(async () => ({})),
      signal: new AbortController().signal,
      tools: ADMIN_WEB_READ_TOOLS,
    });

    expect(registered).not.toContain("list_offers");
    expect(tools.has("list_offers")).toBe(false);
    expect(tools.has("get_offer")).toBe(true);
  });

  it("registers only the tools the operator's role may call", async () => {
    const { context, tools } = fakeModelContext();
    const controller = new AbortController();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(async () => ({})),
      signal: controller.signal,
      tools: ["list_offers", "admin_whoami"],
    });

    // Catalog order, whatever order the allowed list came in.
    expect(registered).toEqual(["admin_whoami", "list_offers"]);
    expect([...tools.keys()]).toEqual(["admin_whoami", "list_offers"]);
    expect(context.registerTool).toHaveBeenCalledTimes(2);
  });

  it("registers nothing for a role that may call no tool", async () => {
    const { context } = fakeModelContext();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(async () => ({})),
      signal: new AbortController().signal,
      tools: [],
    });

    expect(registered).toEqual([]);
    expect(context.registerTool).not.toHaveBeenCalled();
  });

  it("never registers a name outside the read catalog, even when allowed", async () => {
    const { context, tools } = fakeModelContext();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(async () => ({})),
      signal: new AbortController().signal,
      tools: ["approve_offer", "ping", "admin_whoami"],
    });

    expect(registered).toEqual(["admin_whoami"]);
    expect([...tools.keys()]).toEqual(["admin_whoami"]);
  });

  // #5706 S15: an agent spends a per-tool budget, so its load cannot use up
  // the operator's own API rate limits.
  describe("call budget (#5706 S15)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-07T05:00:00.000Z"));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("fails a tool's 21st call in a minute with the wait, and never sends it to the API", async () => {
      const { context, tools } = fakeModelContext();
      const api = client(async () => ({ total: 0, data: [] }));
      await registerAdminWebMcpTools({
        modelContext: context,
        client: api,
        signal: new AbortController().signal,
        tools: ADMIN_WEB_READ_TOOLS,
        limiter: createWebMcpCallLimiter(),
      });
      const listWithdrawals = tools.get("list_withdrawals")!.tool;

      for (let call = 1; call <= 20; call += 1) {
        await listWithdrawals.execute({}, executeOptions());
      }
      expect(api.paths).toHaveLength(20);

      await vi.advanceTimersByTimeAsync(30_000);
      await expect(
        listWithdrawals.execute({}, executeOptions()),
      ).rejects.toThrow(/^rate limited, retry after 30 s$/);
      expect(api.paths).toHaveLength(20);

      // Another tool keeps its own budget.
      await tools.get("admin_whoami")!.tool.execute({}, executeOptions());
      expect(api.paths).toEqual([
        ...Array(20).fill("/admin/withdraw-all?page=1"),
        "/admin/profile",
      ]);
    });

    it("sends at most 2 tool calls to the API at once", async () => {
      const { context, tools } = fakeModelContext();
      const pending: Array<() => void> = [];
      const api = client(
        () =>
          new Promise((resolve) => {
            pending.push(() => resolve({}));
          }),
      );
      await registerAdminWebMcpTools({
        modelContext: context,
        client: api,
        signal: new AbortController().signal,
        tools: ADMIN_WEB_READ_TOOLS,
        limiter: createWebMcpCallLimiter(),
      });

      const calls = ["admin_whoami", "list_banners", "list_markets"].map(
        (name) => tools.get(name)!.tool.execute({}, executeOptions()),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(api.paths).toEqual(["/admin/profile", "/admin/banner-home"]);

      pending.shift()!();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.paths).toEqual([
        "/admin/profile",
        "/admin/banner-home",
        "/admin/market-availability",
      ]);
      for (const finish of pending.splice(0)) finish();
      await Promise.all(calls);
    });
  });

  it("registers nothing once the signal is already aborted", async () => {
    const { context } = fakeModelContext();
    const controller = new AbortController();
    controller.abort();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(async () => ({})),
      signal: controller.signal,
      tools: ADMIN_WEB_READ_TOOLS,
    });

    expect(registered).toEqual([]);
    expect(context.registerTool).not.toHaveBeenCalled();
  });
});
