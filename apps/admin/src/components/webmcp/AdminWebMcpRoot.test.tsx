// @vitest-environment happy-dom
import { ADMIN_WEB_READ_TOOLS } from "@gogocash/admin-mcp/browser";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiRoleFloor } from "@/lib/rbac/roles";

import AdminWebMcpRoot from "./AdminWebMcpRoot";

const perms = vi.hoisted(() => ({ apiRole: "viewer" as string | undefined }));
const planted = vi.hoisted(() => ({
  floors: null as Record<string, ApiRoleFloor> | null,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: perms.apiRole }),
}));

// Every backing route is viewer-floor today, so a raised floor is planted to
// prove a viewer is never offered a tool above viewer.
vi.mock("@/lib/webmcp/toolRoleFloors", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/webmcp/toolRoleFloors")>();
  return {
    ...actual,
    webMcpToolsForRole: (apiRole: unknown) =>
      actual.webMcpToolsForRole(
        apiRole,
        planted.floors ?? actual.WEBMCP_TOOL_ROLE_FLOORS,
      ),
  };
});

type Registration = { name: string; signal?: AbortSignal };

function installModelContext() {
  const registrations: Registration[] = [];
  const registerTool = vi.fn(
    async (tool: { name: string }, options?: { signal?: AbortSignal }) => {
      registrations.push({ name: tool.name, signal: options?.signal });
    },
  );
  Object.defineProperty(document, "modelContext", {
    configurable: true,
    value: { registerTool },
  });
  return { registerTool, registrations };
}

/** The tools still registered: aborting a signal unregisters its tools. */
const live = (registrations: Registration[]) =>
  registrations
    .filter((entry) => entry.signal && !entry.signal.aborted)
    .map((entry) => entry.name);

const ABOVE_VIEWER: Record<string, ApiRoleFloor> = {
  list_withdrawals: "approver",
  get_fee_rate: "support",
};

async function plantFloors(raised: Record<string, ApiRoleFloor>) {
  const { WEBMCP_TOOL_ROLE_FLOORS } = await vi.importActual<
    typeof import("@/lib/webmcp/toolRoleFloors")
  >("@/lib/webmcp/toolRoleFloors");
  planted.floors = { ...WEBMCP_TOOL_ROLE_FLOORS, ...raised };
}

describe("AdminWebMcpRoot", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api-preview.gogocash.co");
    perms.apiRole = "viewer";
    planted.floors = null;
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    delete (document as Document & { modelContext?: unknown }).modelContext;
  });

  it("registers nothing while the flag is off, even in a capable browser", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "0");
    const { registerTool } = installModelContext();

    const { container } = render(<AdminWebMcpRoot />);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(container.innerHTML).toBe("");
    expect(registerTool).not.toHaveBeenCalled();
  });

  it("does nothing in a browser without WebMCP", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");

    const { container } = render(<AdminWebMcpRoot />);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(container.innerHTML).toBe("");
  });

  it("registers the read tools and unregisters them on unmount", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
    const { registrations } = installModelContext();

    const { unmount } = render(<AdminWebMcpRoot />);

    await waitFor(() =>
      expect(registrations.map((entry) => entry.name)).toEqual([
        ...ADMIN_WEB_READ_TOOLS,
      ]),
    );
    const signals = new Set(registrations.map((entry) => entry.signal));
    expect(signals.size).toBe(1);
    const [signal] = [...signals];
    expect(signal?.aborted).toBe(false);

    unmount();

    expect(signal?.aborted).toBe(true);
  });

  it("never offers a viewer a tool above viewer", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
    await plantFloors(ABOVE_VIEWER);
    const { registrations } = installModelContext();

    render(<AdminWebMcpRoot />);

    await waitFor(() =>
      expect(live(registrations)).toEqual(
        ADMIN_WEB_READ_TOOLS.filter((name) => !(name in ABOVE_VIEWER)),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(registrations.map((entry) => entry.name)).not.toContain(
      "list_withdrawals",
    );
    expect(registrations.map((entry) => entry.name)).not.toContain(
      "get_fee_rate",
    );
  });

  it("registers nothing for a role the API refuses on every read", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
    perms.apiRole = "marketing_ops";
    const { registerTool } = installModelContext();

    render(<AdminWebMcpRoot />);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(registerTool).not.toHaveBeenCalled();
  });

  it("registers again, under a fresh signal, when the role rises", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
    await plantFloors(ABOVE_VIEWER);
    const { registrations } = installModelContext();

    const { rerender } = render(<AdminWebMcpRoot />);
    await waitFor(() =>
      expect(live(registrations)).toHaveLength(ADMIN_WEB_READ_TOOLS.length - 2),
    );
    const viewerSignal = registrations[0]?.signal;

    perms.apiRole = "approver";
    rerender(<AdminWebMcpRoot />);

    expect(viewerSignal?.aborted).toBe(true);
    await waitFor(() =>
      expect(live(registrations)).toEqual([...ADMIN_WEB_READ_TOOLS]),
    );
    const approverSignals = new Set(
      registrations
        .filter((entry) => entry.signal !== viewerSignal)
        .map((entry) => entry.signal),
    );
    expect(approverSignals.size).toBe(1);
  });

  it("withdraws the tools a lowered role cannot call", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
    await plantFloors(ABOVE_VIEWER);
    perms.apiRole = "superadmin";
    const { registrations } = installModelContext();

    const { rerender } = render(<AdminWebMcpRoot />);
    await waitFor(() =>
      expect(live(registrations)).toEqual([...ADMIN_WEB_READ_TOOLS]),
    );

    perms.apiRole = "viewer";
    rerender(<AdminWebMcpRoot />);

    await waitFor(() =>
      expect(live(registrations)).toEqual(
        ADMIN_WEB_READ_TOOLS.filter((name) => !(name in ABOVE_VIEWER)),
      ),
    );
  });

  it("drops every tool when the session turns into a role with none", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
    const { registrations } = installModelContext();

    const { rerender } = render(<AdminWebMcpRoot />);
    await waitFor(() =>
      expect(live(registrations)).toEqual([...ADMIN_WEB_READ_TOOLS]),
    );

    perms.apiRole = "marketing_ops";
    rerender(<AdminWebMcpRoot />);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(live(registrations)).toEqual([]);
    expect(registrations).toHaveLength(ADMIN_WEB_READ_TOOLS.length);
  });

  it("registers again when the role changes, even to the same tool list", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
    const { registrations } = installModelContext();

    const { rerender } = render(<AdminWebMcpRoot />);
    await waitFor(() =>
      expect(live(registrations)).toEqual([...ADMIN_WEB_READ_TOOLS]),
    );
    const viewerSignal = registrations[0]?.signal;

    perms.apiRole = "superadmin";
    rerender(<AdminWebMcpRoot />);

    expect(viewerSignal?.aborted).toBe(true);
    await waitFor(() =>
      expect(live(registrations)).toEqual([...ADMIN_WEB_READ_TOOLS]),
    );
    expect(registrations).toHaveLength(2 * ADMIN_WEB_READ_TOOLS.length);
  });
});
