"use client";

import { useEffect } from "react";

import {
  resolveAdminApiBaseURL,
  resolveAdminRuntimeApiUrl,
} from "@/lib/backendProxy";
import { isAdminWebMcpEnabled } from "@/lib/webmcp/flag";
import type { ModelContextLike } from "@/lib/webmcp/registerAdminWebMcp";

/**
 * Offers the admin read tools to the browser's WebMCP agent
 * (`document.modelContext`). Mounted inside AuthGuard, so it exists only while
 * an operator is signed in; unmounting (sign-out, leaving the panel) aborts
 * the shared signal and the browser unregisters every tool.
 *
 * The tool code (and the Admin MCP catalog it reuses) is loaded only when the
 * flag is on and the browser supports WebMCP.
 */
export default function AdminWebMcpRoot() {
  const enabled = isAdminWebMcpEnabled();

  useEffect(() => {
    if (!enabled) return;
    const modelContext = (
      document as Document & { modelContext?: ModelContextLike }
    ).modelContext;
    if (typeof modelContext?.registerTool !== "function") return;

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
      });
    })();

    return () => controller.abort();
  }, [enabled]);

  return null;
}
