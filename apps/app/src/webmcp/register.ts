import type { WebMcpSession } from "./session";
import {
  executeSiteTool,
  SITE_TOOL_SPECS,
  type ModelContextLike,
  type SiteToolName,
} from "./tools";

export async function registerDocumentTool(
  tool: Parameters<ModelContextLike["registerTool"]>[0],
  options?: { signal?: AbortSignal },
) {
  const modelContext = document.modelContext;
  if (typeof modelContext?.registerTool !== "function") {
    throw new Error(
      "WebMCP document.modelContext.registerTool is not available",
    );
  }
  await modelContext.registerTool(
    {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
      execute: tool.execute,
    },
    options,
  );
}

export function browserModelContext(): ModelContextLike | null {
  const doc = globalThis.document as
    | { modelContext?: ModelContextLike }
    | undefined;
  const context = doc?.modelContext;
  if (!context || typeof context.registerTool !== "function") return null;
  return context;
}

export async function attachWebMcp(
  session: WebMcpSession,
  options?: { onChange?: () => void },
) {
  if (!browserModelContext()) return null;
  return syncSiteTools(
    session,
    { registerTool: registerDocumentTool },
    options,
  );
}

export async function syncSiteTools(
  session: WebMcpSession,
  context: ModelContextLike,
  options?: { onChange?: () => void },
) {
  let controller: AbortController | null = null;

  const refresh = async () => {
    controller?.abort();
    controller = new AbortController();
    const live = session.registeredToolNames();
    for (const name of live) {
      const spec = SITE_TOOL_SPECS[name as SiteToolName];
      if (!spec) continue;
      await context.registerTool(
        {
          name: spec.name,
          description: spec.description,
          inputSchema: spec.inputSchema,
          annotations: spec.annotations,
          execute: async (input) => {
            const result = await executeSiteTool(
              session,
              spec.name,
              input && typeof input === "object"
                ? (input as Record<string, unknown>)
                : {},
            );
            await refresh();
            options?.onChange?.();
            return result;
          },
        },
        { signal: controller.signal },
      );
    }
  };

  await refresh();

  return {
    refresh,
    dispose() {
      controller?.abort();
      controller = null;
    },
  };
}
