import { describe, expect, it } from "vitest";

import { PUBLIC_ROUTES, resolveRouteAccess } from "@admin/auth/routeAccess";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

describe("resolveRouteAccess", () => {
  it("lets a signed-out operator reach ONLY the directory and sign-in", () => {
    expect([...PUBLIC_ROUTES].sort()).toEqual(["/", "/sign-in"]);
    for (const route of PUBLIC_ROUTES) {
      expect(resolveRouteAccess("signed-out", route)).toEqual({ allow: true });
    }
  });

  it("REFUSES every product screen when signed out", () => {
    // Including read-only ones. Failing closed at the API is the last line, not
    // the only one.
    for (const entry of SCREEN_REGISTRY) {
      expect(
        resolveRouteAccess("signed-out", entry.route),
        entry.route,
      ).toEqual({ allow: false, redirectTo: "/sign-in" });
    }
  });

  it("does NOT redirect while the store is still being read", () => {
    // Redirecting here bounces an operator with a valid session to sign-in on
    // every cold start, and they learn to re-enter a password nothing needed.
    expect(resolveRouteAccess("loading", "/fee")).toEqual({
      allow: false,
      redirectTo: null,
    });
  });

  it("allows product screens once signed in", () => {
    for (const route of ["/fee", "/withdraw/[id]", "/dashboard"]) {
      expect(resolveRouteAccess("signed-in", route), route).toEqual({
        allow: true,
      });
    }
  });

  it("redirects a signed-in operator away from sign-in to prevent identity replacement", () => {
    expect(resolveRouteAccess("signed-in", "/sign-in")).toEqual({
      allow: false,
      redirectTo: "/",
    });
  });

  it("refuses an unknown route when signed out rather than defaulting open", () => {
    expect(resolveRouteAccess("signed-out", "/not-a-route")).toMatchObject({
      allow: false,
    });
  });
});
