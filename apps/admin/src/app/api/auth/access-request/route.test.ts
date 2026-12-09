import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ACCESS_JWT_HEADER } from "@/lib/cloudflareAccess";
import { GET, POST } from "./route";

describe("/api/auth/access-request", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function setupEnv() {
    vi.stubEnv("API_URL", "https://api-preview.gogocash.co");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api-preview.gogocash.co");
    vi.stubEnv("ADMIN_FORWARDER_SECRET", "forwarder-secret-123");
  }

  it("GET rejects missing Access header cleanly", async () => {
    setupEnv();
    const res = await GET(
      new NextRequest(
        "https://admin-preview.gogocash.co/api/auth/access-request",
      ),
    );
    expect(res.status).toBe(401);
  });

  it("GET forwards Access assertion to POST /admin/access-requests/mine", async () => {
    setupEnv();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          email: "new@gogocash.co",
          whitelisted: false,
          request: null,
        }),
        { status: 200 },
      ),
    );
    const res = await GET(
      new NextRequest(
        "https://admin-preview.gogocash.co/api/auth/access-request",
        { headers: { [ACCESS_JWT_HEADER]: "human-access-jwt" } },
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      email: "new@gogocash.co",
      whitelisted: false,
      request: null,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-preview.gogocash.co/admin/access-requests/mine",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ accessToken: "human-access-jwt" }),
      }),
    );
  });

  it("POST forwards validated fields to POST /admin/access-requests/submit", async () => {
    setupEnv();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "req-1",
          email: "new@gogocash.co",
          status: "pending",
        }),
        { status: 201 },
      ),
    );

    const res = await POST(
      new NextRequest(
        "https://admin-preview.gogocash.co/api/auth/access-request",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [ACCESS_JWT_HEADER]: "human-access-jwt",
          },
          body: JSON.stringify({
            purpose: "Review Thailand affiliate offers.",
            displayName: "Somchai",
            requestedRole: "editor",
          }),
        },
      ),
    );
    expect(res.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-preview.gogocash.co/admin/access-requests/submit",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          purpose: "Review Thailand affiliate offers.",
          displayName: "Somchai",
          requestedRole: "editor",
          accessToken: "human-access-jwt",
        }),
      }),
    );
  });

  it("POST rejects cross-site requests without forwarding upstream", async () => {
    setupEnv();
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const res = await POST(
      new NextRequest(
        "https://admin-preview.gogocash.co/api/auth/access-request",
        {
          method: "POST",
          headers: {
            "content-type": "text/plain",
            origin: "https://evil.gogocash.co",
            "sec-fetch-site": "same-site",
            [ACCESS_JWT_HEADER]: "human-access-jwt",
          },
          body: JSON.stringify({
            purpose: "Cross-site spoofed purpose.",
          }),
        },
      ),
    );
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
