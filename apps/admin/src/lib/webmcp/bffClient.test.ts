// @vitest-environment happy-dom
import { AdminMcpApiError } from "@gogocash/admin-mcp/browser";
import { ADMIN_AGENT_HEADER } from "@gogocash/contracts";
import { describe, expect, it, vi } from "vitest";

import { createBffAdminMcpClient } from "./bffClient";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("createBffAdminMcpClient", () => {
  it("calls the same-origin BFF path with the operator's cookie session only", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));
    const client = createBffAdminMcpClient({
      baseUrl: "/api/backend/",
      fetchImpl,
    });

    await expect(client.request("/admin/profile")).resolves.toEqual({
      ok: true,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/api/backend/admin/profile");
    expect(init.credentials).toBe("same-origin");
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get("accept")).toBe("application/json");
    // The BFF attaches the Nest bearer server-side. A browser-supplied one
    // would be stripped anyway; never send it.
    expect(headers.has("authorization")).toBe(false);
  });

  // The in-page tools are read-only, and in the browser the API's MCP
  // allowlist never applies, so the transport itself refuses anything else.
  it("refuses non-GET methods and dot segments without calling the BFF", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}));
    const client = createBffAdminMcpClient({
      baseUrl: "/api/backend",
      fetchImpl,
    });

    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      await expect(
        client.request("/admin/top-brands", { method, body: "{}" }),
      ).rejects.toThrow(/read-only/);
    }
    for (const path of [
      "/offer/admin/..",
      "/offer/admin/../user",
      "/offer/admin/.",
      "/admin/./profile",
      "/offer/admin/%2e%2e",
    ]) {
      await expect(client.request(path)).rejects.toThrow(/path/);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // #5706 S17: the API writes `via: webmcp` on the read entry from this
  // header, and Platform activity shows "via browser agent".
  it("names itself as the browser agent on every request, whatever the caller sent", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}));
    const client = createBffAdminMcpClient({
      baseUrl: "/api/backend",
      fetchImpl,
    });

    await client.request("/admin/profile");
    await client.request("/admin/withdraw-all?page=1", {
      headers: { [ADMIN_AGENT_HEADER]: "page" },
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const call of fetchImpl.mock.calls as unknown as [
      string,
      RequestInit,
    ][]) {
      expect(new Headers(call[1].headers).get(ADMIN_AGENT_HEADER)).toBe(
        "webmcp",
      );
    }
  });

  it("passes the caller's abort signal to fetch", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}));
    const client = createBffAdminMcpClient({
      baseUrl: "/api/backend",
      fetchImpl,
    });
    const controller = new AbortController();

    await client.request("/admin/profile", { signal: controller.signal });

    const [, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(init.signal).toBe(controller.signal);
  });

  it("throws the status without redirecting when the session has expired", async () => {
    const before = window.location.href;
    const client = createBffAdminMcpClient({
      baseUrl: "/api/backend",
      fetchImpl: async () => jsonResponse({ message: "Unauthorized" }, 401),
    });

    const failure = client.request("/admin/withdraw-all?page=1");

    await expect(failure).rejects.toBeInstanceOf(AdminMcpApiError);
    await expect(failure).rejects.toMatchObject({ status: 401 });
    expect(window.location.href).toBe(before);
  });
});
