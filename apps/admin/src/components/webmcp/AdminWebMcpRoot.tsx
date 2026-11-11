"use client";

import { useEffect, useRef } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  resolveAdminApiBaseURL,
  resolveAdminRuntimeApiUrl,
} from "@/lib/backendProxy";
import { isAdminWebMcpEnabled } from "@/lib/webmcp/flag";
import type { ModelContextLike } from "@/lib/webmcp/registerAdminWebMcp";
import { webMcpToolsForRole } from "@/lib/webmcp/toolRoleFloors";
import { useReportAdmin } from "@/redesign/ui/useReportAdmin";

/**
 * Offers the admin read tools to the browser's WebMCP agent
 * (`document.modelContext`). Mounted inside AuthGuard, so it exists only while
 * an operator is signed in; unmounting (sign-out, leaving the panel) aborts
 * the shared signal and the browser unregisters every tool.
 *
 * Only the tools the operator's API role may call are offered (#5706), so a
 * viewer never sees a tool above viewer. When the session's role changes
 * (another account signed in from a second tab), the signal is aborted and
 * the new role's tools are registered under a fresh one.
 *
 * The tool code (and the Admin MCP catalog it reuses) is loaded only when the
 * flag is on, the browser supports WebMCP and the role may call some tool.
 * `admin_recent_problems` (#5710 E6) goes through the same gate: no tool is
 * registered, and no tool code is loaded, unless the build flag is exactly
 * "1". With the flag off this component still reads the role and the session,
 * as it did before, and does nothing with them.
 */
export default function AdminWebMcpRoot() {
  const enabled = isAdminWebMcpEnabled();
  const { apiRole } = usePermissions();
  const roleKey = typeof apiRole === "string" ? apiRole : "";
  const toolKey = webMcpToolsForRole(apiRole).join(",");
  // The signed-in admin as a report may say it, for the tools that read this
  // tab. A ref, updated after every render, so a call reads the session as it
  // is then and a new name never re-registers the tools.
  const admin = useReportAdmin();
  const adminRef = useRef(admin);
  useEffect(() => {
    adminRef.current = admin;
  });

  useEffect(() => {
    if (!enabled || toolKey === "") return;
    const modelContext = (
      document as Document & { modelContext?: ModelContextLike }
    ).modelContext;
    if (typeof modelContext?.registerTool !== "function") return;

    const tools = toolKey.split(",");
    const controller = new AbortController();
    void (async () => {
      const [{ registerAdminWebMcpTools }, { createBffAdminMcpClient }] =
        await Promise.all([
          import("@/lib/webmcp/registerAdminWebMcp"),
          import("@/lib/webmcp/bffClient"),
        ]);
      if (controller.signal.aborted) return;
      const baseUrl = resolveAdminApiBaseURL({
        realApiUrl: resolveAdminRuntimeApiUrl({
          isBrowser: true,
          publicApiUrl: process.env.NEXT_PUBLIC_API_URL,
          serverApiUrl: undefined,
        }),
        isBrowser: true,
      });
      await registerAdminWebMcpTools({
        modelContext,
        client: createBffAdminMcpClient({ baseUrl }),
        signal: controller.signal,
        tools,
        admin: () => adminRef.current,
      });
    })();

    return () => controller.abort();
    // `roleKey` is a dependency on purpose: a new role re-registers even when
    // its tool list is the same, so nothing offered to the last role stays.
  }, [enabled, roleKey, toolKey]);

  return null;
}
