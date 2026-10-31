/**
 * The edge guard (`src/proxy.ts`) opens Access denied with the page it
 * blocked, so 1A can name it (#4334). Only the path goes along, never the
 * blocked page's own query. Driven through the real proxy with a real
 * NextAuth session cookie.
 */
import { encode } from "next-auth/jwt";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEV_NEXTAUTH_SECRET } from "@/lib/nextAuthSecret";
import { proxy } from "@/proxy";

beforeEach(() => {
  vi.stubEnv("NEXTAUTH_SECRET", DEV_NEXTAUTH_SECRET);
  // An http NEXTAUTH_URL keeps the plain cookie name, as on a local admin.
  vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A request from a signed-in admin with this role. */
async function signedIn(path: string, role: string): Promise<NextRequest> {
  const cookie = await encode({
    token: { sub: "a4", email: "analyst@gogocash.co", role },
    secret: DEV_NEXTAUTH_SECRET,
  });
  return new NextRequest(`https://admin.gogocash.co${path}`, {
    headers: { cookie: `next-auth.session-token=${cookie}` },
  });
}

function redirectTarget(response: Response): URL | null {
  const location = response.headers.get("location");
  return location ? new URL(location) : null;
}

describe("the edge guard sends the blocked page to Access denied", () => {
  it("given the analyst, a viewer, opens Roles > then /403 is told /roles", async () => {
    const target = redirectTarget(
      await proxy(await signedIn("/roles", "viewer")),
    );

    expect(target?.pathname).toBe("/403");
    expect(target?.searchParams.get("from")).toBe("/roles");
  });

  it("given the blocked address carries a query > then only its path goes along", async () => {
    const target = redirectTarget(
      await proxy(await signedIn("/roles?tab=custom&q=ops", "viewer")),
    );

    expect(target?.pathname).toBe("/403");
    expect([...(target?.searchParams.entries() ?? [])]).toEqual([
      ["from", "/roles"],
    ]);
  });

  it("given a blocked path with characters a query reserves > then it arrives whole", async () => {
    const target = redirectTarget(
      await proxy(await signedIn("/roles/a&b+c", "viewer")),
    );

    expect([...(target?.searchParams.entries() ?? [])]).toEqual([
      ["from", "/roles/a&b+c"],
    ]);
  });

  it("given a role that may open the page > then no redirect", async () => {
    const response = await proxy(await signedIn("/roles", "super_admin"));

    expect(redirectTarget(response)).toBeNull();
  });
});
