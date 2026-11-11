// @vitest-environment happy-dom
/**
 * #5710 E6: the registry offers `admin_recent_problems` beside the catalog
 * tools and holds it to the same rules: only when the operator's role may call
 * it (the `tools` list), under the same signal, within the same call budget.
 * It has no API route, so it must never reach the API, and it is offered only
 * while this tab keeps the problem log it reads.
 */
import {
  ADMIN_WEB_READ_TOOLS,
  type AdminMcpClient,
} from "@gogocash/admin-mcp/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearProblemLog,
  installConsoleErrorLog,
} from "@/lib/diagnostics/problemLog";
import type { ReportAdmin } from "@/redesign/ui/problemReport";

import { createWebMcpCallLimiter } from "./callBudget";
import {
  registerAdminWebMcpTools,
  type ModelContextLike,
  type ModelContextToolLike,
} from "./registerAdminWebMcp";
import { RECENT_PROBLEMS_TOOL } from "./toolRoleFloors";

const ADMIN: ReportAdmin = { role: "viewer", scopeKind: "hq", ownValues: [] };
const ALL_TOOLS = [...ADMIN_WEB_READ_TOOLS, RECENT_PROBLEMS_TOOL];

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

/** An API that counts every request it is asked for. */
function client(
  handler: (path: string) => Promise<unknown> = async () => ({}),
): AdminMcpClient & { paths: string[] } {
  const paths: string[] = [];
  return {
    paths,
    request: (async (path: string) => {
      paths.push(path);
      return handler(path);
    }) as AdminMcpClient["request"],
  };
}

const executeOptions = () => ({ signal: new AbortController().signal });

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, json: async () => ({}) })),
  );
  clearProblemLog();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("registering admin_recent_problems", () => {
  it("registers it after the catalog tools, read-only and untrusted, under the same signal", async () => {
    const { context, tools } = fakeModelContext();
    const controller = new AbortController();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: controller.signal,
      tools: ALL_TOOLS,
      admin: () => ADMIN,
    });

    expect(registered).toEqual(ALL_TOOLS);
    expect([...tools.keys()]).toEqual(ALL_TOOLS);
    const { tool, signal } = tools.get(RECENT_PROBLEMS_TOOL)!;
    expect(tool.annotations).toEqual({
      readOnlyHint: true,
      untrustedContentHint: true,
    });
    expect(tool.inputSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
    });
    expect(signal).toBe(controller.signal);
  });

  it("does not register it when the role's tool list leaves it out", async () => {
    const { context, tools } = fakeModelContext();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: new AbortController().signal,
      tools: ADMIN_WEB_READ_TOOLS,
      admin: () => ADMIN,
    });

    expect(registered).toEqual([...ADMIN_WEB_READ_TOOLS]);
    expect(tools.has(RECENT_PROBLEMS_TOOL)).toBe(false);
  });

  it("registers only it for a role whose list holds only it", async () => {
    const { context, tools } = fakeModelContext();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: new AbortController().signal,
      tools: [RECENT_PROBLEMS_TOOL],
      admin: () => ADMIN,
    });

    expect(registered).toEqual([RECENT_PROBLEMS_TOOL]);
    expect([...tools.keys()]).toEqual([RECENT_PROBLEMS_TOOL]);
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["none", "none"],
    ["only unknown pieces", "not-a-piece"],
  ])(
    "does not register it while the design mix is %s, because the tab keeps no problem log",
    async (_label, mix) => {
      // `undefined` removes the variable: the real "unset", not an empty one.
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const { context, tools } = fakeModelContext();

      const registered = await registerAdminWebMcpTools({
        modelContext: context,
        client: client(),
        signal: new AbortController().signal,
        tools: ALL_TOOLS,
        admin: () => ADMIN,
      });

      expect(registered).toEqual([...ADMIN_WEB_READ_TOOLS]);
      expect(tools.has(RECENT_PROBLEMS_TOOL)).toBe(false);
    },
  );

  it("registers nothing once the signal is already aborted", async () => {
    const { context } = fakeModelContext();
    const controller = new AbortController();
    controller.abort();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: controller.signal,
      tools: [RECENT_PROBLEMS_TOOL],
      admin: () => ADMIN,
    });

    expect(registered).toEqual([]);
    expect(context.registerTool).not.toHaveBeenCalled();
  });

  it("keeps registering the catalog tools when the browser refuses this one", async () => {
    const { context, tools } = fakeModelContext({
      failFor: RECENT_PROBLEMS_TOOL,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: new AbortController().signal,
      tools: ALL_TOOLS,
      admin: () => ADMIN,
    });

    expect(registered).toEqual([...ADMIN_WEB_READ_TOOLS]);
    expect(tools.has("list_offers")).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      "[webmcp] admin_recent_problems was not registered: InvalidStateError",
    );
  });

  it("still registers it when the browser refuses a catalog tool", async () => {
    const { context, tools } = fakeModelContext({ failFor: "list_offers" });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: new AbortController().signal,
      tools: ALL_TOOLS,
      admin: () => ADMIN,
    });

    expect(registered).not.toContain("list_offers");
    expect(registered).toContain(RECENT_PROBLEMS_TOOL);
    expect(tools.has(RECENT_PROBLEMS_TOOL)).toBe(true);
  });
});

describe("calling admin_recent_problems", () => {
  it("answers from this tab and never reaches the API", async () => {
    const { context, tools } = fakeModelContext();
    const api = client(async () => {
      throw new Error("the problems tool reached the API");
    });
    await registerAdminWebMcpTools({
      modelContext: context,
      client: api,
      signal: new AbortController().signal,
      tools: ALL_TOOLS,
      admin: () => ADMIN,
    });

    const result = await tools
      .get(RECENT_PROBLEMS_TOOL)!
      .tool.execute({}, executeOptions());

    expect(api.paths).toEqual([]);
    expect(result).toMatchObject({
      admin: { role: "viewer", scope_kind: "hq" },
      failed_calls: [],
      console_errors: [],
    });
  });

  it("refuses input, as the tool does, so no filter is answered that was not applied", async () => {
    const { context, tools } = fakeModelContext();
    await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: new AbortController().signal,
      tools: ALL_TOOLS,
      admin: () => ADMIN,
    });

    await expect(
      tools
        .get(RECENT_PROBLEMS_TOOL)!
        .tool.execute({ limit: 3 }, executeOptions()),
    ).rejects.toThrow(/^Invalid tool arguments\.$/);
  });

  it("reads the admin at each call, so a session that changed after registering is not stale", async () => {
    const { context, tools } = fakeModelContext();
    let admin: ReportAdmin = { ...ADMIN, ownValues: [] };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const uninstall = installConsoleErrorLog();
    try {
      console.error("Welcome back Pim Srisuk, the save failed");
      await registerAdminWebMcpTools({
        modelContext: context,
        client: client(),
        signal: new AbortController().signal,
        tools: ALL_TOOLS,
        admin: () => admin,
      });
      const tool = tools.get(RECENT_PROBLEMS_TOOL)!.tool;

      const before = await tool.execute({}, executeOptions());
      admin = { ...ADMIN, ownValues: ["Pim Srisuk"] };
      const after = await tool.execute({}, executeOptions());

      expect(JSON.stringify(before)).toContain("Pim Srisuk");
      expect(JSON.stringify(after)).not.toMatch(/pim|srisuk/i);
      expect(JSON.stringify(after)).toContain(
        "Welcome back [personal], the save failed",
      );
    } finally {
      uninstall();
    }
  });

  it("answers with nobody signed in as an unknown admin, never an error", async () => {
    const { context, tools } = fakeModelContext();
    await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: new AbortController().signal,
      tools: ALL_TOOLS,
    });

    const result = await tools
      .get(RECENT_PROBLEMS_TOOL)!
      .tool.execute({}, executeOptions());

    expect(result).toMatchObject({
      admin: { role: null, scope_kind: null },
    });
  });
});

describe("the call budget applies to admin_recent_problems (#5706 S15)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-07T05:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fails its 21st call in a minute with the wait, and does no work for it", async () => {
    const { context, tools } = fakeModelContext();
    const api = client();
    await registerAdminWebMcpTools({
      modelContext: context,
      client: api,
      signal: new AbortController().signal,
      tools: ALL_TOOLS,
      limiter: createWebMcpCallLimiter(),
      admin: () => ADMIN,
    });
    const problems = tools.get(RECENT_PROBLEMS_TOOL)!.tool;
    const reads = vi.spyOn(document, "querySelectorAll");

    for (let call = 1; call <= 20; call += 1) {
      await problems.execute({}, executeOptions());
    }
    const readsAfterTwenty = reads.mock.calls.length;
    expect(readsAfterTwenty).toBeGreaterThanOrEqual(20);

    await vi.advanceTimersByTimeAsync(30_000);
    await expect(problems.execute({}, executeOptions())).rejects.toThrow(
      /^rate limited, retry after 30 s$/,
    );
    expect(reads.mock.calls.length).toBe(readsAfterTwenty);

    // Another tool keeps its own budget.
    await tools.get("admin_whoami")!.tool.execute({}, executeOptions());
    expect(api.paths).toEqual(["/admin/profile"]);
  });

  it("waits behind two calls running at once, like every other tool", async () => {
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
      tools: ALL_TOOLS,
      limiter: createWebMcpCallLimiter(),
      admin: () => ADMIN,
    });
    const running = ["admin_whoami", "list_banners"].map((name) =>
      tools.get(name)!.tool.execute({}, executeOptions()),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(api.paths).toEqual(["/admin/profile", "/admin/banner-home"]);

    let answered = false;
    const problems = tools
      .get(RECENT_PROBLEMS_TOOL)!
      .tool.execute({}, executeOptions())
      .then((result) => {
        answered = true;
        return result;
      });
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toBe(false);

    pending.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    await expect(problems).resolves.toMatchObject({ failed_calls: [] });
    for (const finish of pending.splice(0)) finish();
    await Promise.all(running);
  });

  it("refuses a call made after the tools were withdrawn, before it reads anything or spends budget", async () => {
    const { context, tools } = fakeModelContext();
    const registration = new AbortController();
    const limiter = createWebMcpCallLimiter({ perToolPerMinute: 1 });
    await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: registration.signal,
      tools: ALL_TOOLS,
      limiter,
      admin: () => ADMIN,
    });
    const problems = tools.get(RECENT_PROBLEMS_TOOL)!.tool;
    const reads = vi.spyOn(document, "querySelectorAll");

    registration.abort();
    await expect(problems.execute({}, executeOptions())).rejects.toMatchObject({
      name: "AbortError",
    });

    expect(reads).not.toHaveBeenCalled();
    await expect(
      limiter.run(RECENT_PROBLEMS_TOOL, async () => "ok"),
    ).resolves.toBe("ok");
  });

  it("refuses a call withdrawn between getting its slot and reading the log", async () => {
    const { context, tools } = fakeModelContext();
    const registration = new AbortController();
    await registerAdminWebMcpTools({
      modelContext: context,
      client: client(),
      signal: registration.signal,
      tools: ALL_TOOLS,
      limiter: createWebMcpCallLimiter(),
      admin: () => ADMIN,
    });
    const problems = tools.get(RECENT_PROBLEMS_TOOL)!.tool;
    const reads = vi.spyOn(document, "querySelectorAll");

    // The call has its slot and its read is one microtask away.
    const answer = problems.execute({}, executeOptions());
    registration.abort();

    await expect(answer).rejects.toMatchObject({ name: "AbortError" });
    expect(reads).not.toHaveBeenCalled();
  });
});
