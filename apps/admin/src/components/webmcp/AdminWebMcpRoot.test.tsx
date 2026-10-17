// @vitest-environment happy-dom
import { ADMIN_WEB_READ_TOOLS } from "@gogocash/admin-mcp/browser";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AdminWebMcpRoot from "./AdminWebMcpRoot";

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

describe("AdminWebMcpRoot", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api-preview.gogocash.co");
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
});
