import {
  adminWebReadToolSpecs,
  runAdminWebReadTool,
  type AdminMcpClient,
} from "@gogocash/admin-mcp/browser";

import { problemLogWanted } from "@/lib/diagnostics/problemLog";
import type { ReportAdmin } from "@/redesign/ui/problemReport";

import { sharedWebMcpCallLimiter, type WebMcpCallLimiter } from "./callBudget";
import {
  RECENT_PROBLEMS_TOOL_SPEC,
  runRecentProblemsTool,
  type BrowserToolSpec,
} from "./recentProblemsTool";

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

/** Lets a call be cancelled: its signal rides on every API request. */
function withSignal(
  client: AdminMcpClient,
  signal: AbortSignal,
): AdminMcpClient {
  return {
    request: (path, init) => client.request(path, { ...init, signal }),
  };
}

/**
 * A call ends when the agent cancels it or when its tools are withdrawn
 * (sign-out, unmount or a role change), whichever comes first. So a call
 * still waiting for a slot never starts after the withdrawal, and a running
 * one is cancelled (#5706 review r1 L1).
 */
function callSignal(
  registration: AbortSignal,
  call: AbortSignal | undefined,
): AbortSignal {
  return call ? AbortSignal.any([registration, call]) : registration;
}

/** One tool the panel can offer: how it is described, and how one call runs. */
type OfferedTool = {
  spec: BrowserToolSpec;
  /** `call` ends when the agent cancels it or the tools are withdrawn. */
  run: (input: Record<string, unknown>, call: AbortSignal) => Promise<unknown>;
};

const NO_ADMIN: ReportAdmin = { role: null, scopeKind: null, ownValues: [] };

/**
 * The tools that read this tab and call no API route (#5710 E6), after the
 * catalog's. They are offered only while the tab keeps the log they read (a
 * redesign piece is on, `problemLogWanted`), so an agent is never answered
 * "nothing failed" by a tool that recorded nothing.
 */
function browserOnlyTools(admin: () => ReportAdmin): OfferedTool[] {
  if (!problemLogWanted()) return [];
  return [
    {
      spec: RECENT_PROBLEMS_TOOL_SPEC,
      run: async (input, call) => {
        // A call withdrawn while it waited for its slot reads nothing.
        call.throwIfAborted();
        return runRecentProblemsTool(input, admin());
      },
    },
  ];
}

/**
 * Registers the admin read tools named in `tools` (the ones the operator's
 * role may call, #5706) on `modelContext`, in catalog order, then the
 * browser-only tools named there (`admin_recent_problems`, #5710 E6, when the
 * tab keeps the log it reads). A name outside both is never registered.
 * Aborting `signal` unregisters them all, which is how the panel withdraws
 * them on sign-out, unmount or a role change; it also ends their calls,
 * waiting or running. Every call spends the tool's budget in `limiter`
 * (#5706 S15; the page's shared one unless a test passes its own), a
 * browser-only tool's included. `admin` names the signed-in admin for the
 * browser-only tools, read at each call. Returns the names the browser
 * accepted.
 */
export async function registerAdminWebMcpTools(options: {
  modelContext: ModelContextLike;
  client: AdminMcpClient;
  signal: AbortSignal;
  tools: readonly string[];
  limiter?: WebMcpCallLimiter;
  admin?: () => ReportAdmin;
}): Promise<string[]> {
  const {
    modelContext,
    client,
    signal,
    tools,
    limiter = sharedWebMcpCallLimiter,
    admin = () => NO_ADMIN,
  } = options;
  const registered: string[] = [];

  const offered: OfferedTool[] = [
    ...adminWebReadToolSpecs().map((spec) => ({
      spec,
      run: (input: Record<string, unknown>, call: AbortSignal) =>
        runAdminWebReadTool(spec.name, withSignal(client, call), input),
    })),
    ...browserOnlyTools(admin),
  ];

  for (const { spec, run } of offered) {
    if (signal.aborted) break;
    if (!tools.includes(spec.name)) continue;
    try {
      await modelContext.registerTool(
        {
          name: spec.name,
          description: spec.description,
          inputSchema: spec.inputSchema,
          annotations: spec.annotations,
          execute: (input, executeOptions) => {
            const callAbort = callSignal(signal, executeOptions?.signal);
            return limiter.run(
              spec.name,
              () => run(input ?? {}, callAbort),
              callAbort,
            );
          },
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
