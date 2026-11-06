import {
  adminWebReadToolSpecs,
  runAdminWebReadTool,
  type AdminMcpClient,
} from "@gogocash/admin-mcp/browser";

import { sharedWebMcpCallLimiter, type WebMcpCallLimiter } from "./callBudget";

/**
 * The slice of the WebMCP `ModelContext` interface this module uses
 * (`document.modelContext`, W3C WebML CG draft). Declared locally rather than
 * as a global augmentation so a future lib.dom definition cannot conflict.
 */
export type ModelContextToolLike = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; untrustedContentHint?: boolean };
  execute: (
    input: Record<string, unknown> | undefined,
    options: { signal: AbortSignal },
  ) => Promise<unknown>;
};

export type ModelContextLike = {
  registerTool(
    tool: ModelContextToolLike,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
};

/** Lets the agent cancel a call: its signal rides on every API request. */
function withSignal(
  client: AdminMcpClient,
  signal: AbortSignal | undefined,
): AdminMcpClient {
  if (!signal) return client;
  return {
    request: (path, init) => client.request(path, { ...init, signal }),
  };
}

/**
 * Registers the admin read tools named in `tools` (the ones the operator's
 * role may call, #5706) on `modelContext`, in catalog order. A name outside
 * the read catalog is never registered. Aborting `signal` unregisters them
 * all, which is how the panel withdraws them on sign-out, unmount or a role
 * change. Every call spends the tool's budget in `limiter` (#5706 S15; the
 * page's shared one unless a test passes its own). Returns the names the
 * browser accepted.
 */
export async function registerAdminWebMcpTools(options: {
  modelContext: ModelContextLike;
  client: AdminMcpClient;
  signal: AbortSignal;
  tools: readonly string[];
  limiter?: WebMcpCallLimiter;
}): Promise<string[]> {
  const {
    modelContext,
    client,
    signal,
    tools,
    limiter = sharedWebMcpCallLimiter,
  } = options;
  const registered: string[] = [];

  for (const spec of adminWebReadToolSpecs()) {
    if (signal.aborted) break;
    if (!tools.includes(spec.name)) continue;
    try {
      await modelContext.registerTool(
        {
          name: spec.name,
          description: spec.description,
          inputSchema: spec.inputSchema,
          annotations: spec.annotations,
          execute: (input, executeOptions) =>
            limiter.run(
              spec.name,
              () =>
                runAdminWebReadTool(
                  spec.name,
                  withSignal(client, executeOptions?.signal),
                  input ?? {},
                ),
              executeOptions?.signal,
            ),
        },
        { signal },
      );
      registered.push(spec.name);
    } catch (error) {
      // The browser can refuse a single tool (a duplicate name left over from
      // a fast remount, or a permissions policy). Keep offering the rest, and
      // say which one went missing. Only the DOMException name is logged.
      console.warn(
        `[webmcp] ${spec.name} was not registered: ${
          error instanceof Error ? error.name : "unknown error"
        }`,
      );
    }
  }

  return registered;
}
