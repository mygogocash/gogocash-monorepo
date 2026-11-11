// @vitest-environment happy-dom
import { ADMIN_WEB_READ_TOOLS } from "@gogocash/admin-mcp/browser";
import { cleanup, render, waitFor } from "@testing-library/react";
import { SessionContext } from "next-auth/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearProblemLog,
  installConsoleErrorLog,
} from "@/lib/diagnostics/problemLog";
import type { ApiRoleFloor } from "@/lib/rbac/roles";
import type { ModelContextToolLike } from "@/lib/webmcp/registerAdminWebMcp";
import { RECENT_PROBLEMS_TOOL } from "@/lib/webmcp/toolRoleFloors";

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

type Registration = {
  name: string;
  signal?: AbortSignal;
  tool: ModelContextToolLike;
};

function installModelContext() {
  const registrations: Registration[] = [];
  const registerTool = vi.fn(
    async (tool: ModelContextToolLike, options?: { signal?: AbortSignal }) => {
      registrations.push({ name: tool.name, signal: options?.signal, tool });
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

  // #5710 E6: `admin_recent_problems` reads this tab's problem log. It is
  // offered through the same root, so it is off with the flag, it follows the
  // role floor, and it needs the log (a redesign piece on).
  describe("admin_recent_problems (#5710 E6)", () => {
    beforeEach(() => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
      // A call to the tool starts the read of the build commit: never a real
      // request (happy-dom would try http://localhost:3000).
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({ ok: false, json: async () => ({}) })),
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    const WITH_PROBLEMS = [...ADMIN_WEB_READ_TOOLS, RECENT_PROBLEMS_TOOL];

    it.each([
      ["unset", undefined],
      ["empty", ""],
      ["0", "0"],
      ["true", "true"],
      ["TRUE", "TRUE"],
      [" 1", " 1"],
      ["1 ", "1 "],
    ])(
      "registers nothing, this tool included, while the flag is %s",
      async (_label, flag) => {
        vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", flag);
        const { registerTool } = installModelContext();

        render(<AdminWebMcpRoot />);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(registerTool).not.toHaveBeenCalled();
      },
    );

    it("registers it after the catalog tools under the same signal, and unregisters it on unmount", async () => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
      const { registrations } = installModelContext();

      const { unmount } = render(<AdminWebMcpRoot />);

      await waitFor(() =>
        expect(registrations.map((entry) => entry.name)).toEqual(WITH_PROBLEMS),
      );
      const signals = new Set(registrations.map((entry) => entry.signal));
      expect(signals.size).toBe(1);
      const [signal] = [...signals];

      unmount();

      expect(signal?.aborted).toBe(true);
      expect(live(registrations)).toEqual([]);
    });

    it("does not offer it while no redesign piece is on, because the tab keeps no problem log", async () => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
      const { registrations } = installModelContext();

      render(<AdminWebMcpRoot />);

      await waitFor(() =>
        expect(live(registrations)).toEqual([...ADMIN_WEB_READ_TOOLS]),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(registrations.map((entry) => entry.name)).not.toContain(
        RECENT_PROBLEMS_TOOL,
      );
    });

    it("never offers it to a role below its floor, and offers it, under a fresh signal, once the role reaches it", async () => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
      await plantFloors({ [RECENT_PROBLEMS_TOOL]: "approver" });
      const { registrations } = installModelContext();

      const { rerender } = render(<AdminWebMcpRoot />);
      await waitFor(() =>
        expect(live(registrations)).toEqual([...ADMIN_WEB_READ_TOOLS]),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(registrations.map((entry) => entry.name)).not.toContain(
        RECENT_PROBLEMS_TOOL,
      );
      const viewerSignal = registrations[0]?.signal;

      perms.apiRole = "approver";
      rerender(<AdminWebMcpRoot />);

      expect(viewerSignal?.aborted).toBe(true);
      await waitFor(() => expect(live(registrations)).toEqual(WITH_PROBLEMS));
    });

    it("withdraws it when the role falls below its floor", async () => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
      await plantFloors({ [RECENT_PROBLEMS_TOOL]: "approver" });
      perms.apiRole = "superadmin";
      const { registrations } = installModelContext();

      const { rerender } = render(<AdminWebMcpRoot />);
      await waitFor(() => expect(live(registrations)).toEqual(WITH_PROBLEMS));

      perms.apiRole = "viewer";
      rerender(<AdminWebMcpRoot />);

      await waitFor(() =>
        expect(live(registrations)).toEqual([...ADMIN_WEB_READ_TOOLS]),
      );
    });

    it("offers a custom role nothing at all, this tool included", async () => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
      perms.apiRole = "marketing_ops";
      const { registerTool } = installModelContext();

      render(<AdminWebMcpRoot />);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(registerTool).not.toHaveBeenCalled();
    });

    function withSession(user: Record<string, unknown>, children: ReactNode) {
      const value = {
        data: { expires: "2099-01-01T00:00:00.000Z", user },
        status: "authenticated" as const,
        update: async () => null,
      };
      return (
        <SessionContext.Provider value={value as never}>
          {children}
        </SessionContext.Provider>
      );
    }

    it("answers for the signed-in admin: the role and scope kind from the session, the name removed, and the latest session at each call", async () => {
      vi.stubEnv("NEXT_PUBLIC_ENABLE_WEBMCP", "1");
      clearProblemLog();
      vi.spyOn(console, "error").mockImplementation(() => {});
      const uninstall = installConsoleErrorLog();
      try {
        console.error("Welcome back Pim Srisuk and Nok Jaidee, save failed");
        const { registrations } = installModelContext();
        const pim = {
          id: "665f0c0ffee0000000000c01",
          name: "Pim Srisuk",
          email: "pim@gogocash.co",
          apiRole: "viewer",
          role: "viewer",
          scope: { kind: "country", countryCodes: ["TH"] },
        };

        const { rerender } = render(withSession(pim, <AdminWebMcpRoot />));
        await waitFor(() => expect(live(registrations)).toEqual(WITH_PROBLEMS));
        const signal = registrations[0]?.signal;
        const tool = registrations.find(
          (entry) => entry.name === RECENT_PROBLEMS_TOOL,
        )!.tool;
        const call = () =>
          tool.execute({}, { signal: new AbortController().signal });

        const first = JSON.stringify(await call());
        expect(first).toContain('"role":"viewer"');
        expect(first).toContain('"scope_kind":"country"');
        expect(first).toContain("Welcome back [personal] and Nok Jaidee");
        expect(first).not.toMatch(/pim|srisuk/i);

        // Another account in the same tab: no new registration, the next call
        // already removes that admin's own name.
        rerender(
          withSession(
            { ...pim, name: "Nok Jaidee", email: "nok@gogocash.co" },
            <AdminWebMcpRoot />,
          ),
        );
        const second = JSON.stringify(await call());
        expect(second).toContain("Welcome back Pim Srisuk and [personal]");
        expect(second).not.toMatch(/\bnok\b|jaidee/i);
        expect(signal?.aborted).toBe(false);
      } finally {
        uninstall();
        clearProblemLog();
      }
    });
  });
});
