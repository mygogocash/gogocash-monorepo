import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

import { isPublicPath, proxy } from "./proxy";

describe("isPublicPath", () => {
  it("allows unauthenticated password-reset and invite routes", () => {
    for (const path of [
      "/forgot-password",
      "/reset-password",
      "/accept-invite",
    ]) {
      expect(isPublicPath(path)).toBe(true);
    }
  });

  it("serves the build-time env manifest unauthenticated", () => {
    // #646: scripts/railway-acceptance.sh reads /env-manifest.json from CI to
    // detect a cross-environment image reuse. It has no admin session, so
    // behind auth the release guard only ever sees a 307 to /signin.
    expect(isPublicPath("/env-manifest.json")).toBe(true);
  });

  it("still protects authenticated admin routes", () => {
    expect(isPublicPath("/")).toBe(false);
    expect(isPublicPath("/users")).toBe(false);
  });
});

describe("canonical admin hostname", () => {
  it("redirects the legacy beta hostname with its path and query intact", async () => {
    const response = await proxy(
      new NextRequest(
        "https://admin-beta.gogocash.co/accept-invite?token=opaque&email=user%40example.com",
      ),
    );

    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      "https://admin.gogocash.co/accept-invite?token=opaque&email=user%40example.com",
    );
  });

  it("redirects the forwarded legacy hostname when the edge rewrites Host", async () => {
    const response = await proxy(
      new NextRequest(
        "https://admin.gogocash.co/signin?source=canonical-host-smoke",
        {
          headers: {
            "x-forwarded-host":
              "admin-beta.gogocash.co, gogocash-admin.railway.internal",
          },
        },
      ),
    );

    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      "https://admin.gogocash.co/signin?source=canonical-host-smoke",
    );
  });
});
