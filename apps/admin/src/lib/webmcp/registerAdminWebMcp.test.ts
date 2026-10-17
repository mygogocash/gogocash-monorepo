import {
  AdminMcpApiError,
  ADMIN_WEB_READ_TOOLS,
  type AdminMcpClient,
} from "@gogocash/admin-mcp/browser";
import { describe, expect, it, vi } from "vitest";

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
    });

    expect(registered).not.toContain("list_offers");
    expect(tools.has("list_offers")).toBe(false);
    expect(tools.has("get_offer")).toBe(true);
  });

  it("registers nothing once the signal is already aborted", async () => {
    const { context } = fakeModelContext();
    const controller = new AbortController();
    controller.abort();

    const registered = await registerAdminWebMcpTools({
      modelContext: context,
      client: client(async () => ({})),
      signal: controller.signal,
    });

    expect(registered).toEqual([]);
    expect(context.registerTool).not.toHaveBeenCalled();
  });
});
