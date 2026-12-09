import { describe, expect, it } from "vitest";

import {
  buildAccessSsoRedirectPath,
  isSecureNextAuthCookie,
  nextAuthSessionCookieName,
  shouldUseAccessLogout,
} from "./cloudflareAccessSso";

describe("cloudflareAccessSso helpers", () => {
  it("picks the NextAuth cookie name matching NEXTAUTH_URL HTTPS flag", () => {
    expect(isSecureNextAuthCookie("https://admin-preview.gogocash.co")).toBe(
      true,
    );
    expect(nextAuthSessionCookieName("https://admin-preview.gogocash.co")).toBe(
      "__Secure-next-auth.session-token",
    );
    expect(isSecureNextAuthCookie("http://localhost:3000")).toBe(false);
    expect(nextAuthSessionCookieName("http://localhost:3000")).toBe(
      "next-auth.session-token",
    );
  });

  it("enables Cloudflare Access logout on admin hosts only", () => {
    expect(shouldUseAccessLogout("admin.gogocash.co")).toBe(true);
    expect(shouldUseAccessLogout("admin-preview.gogocash.co")).toBe(true);
    expect(shouldUseAccessLogout("ADMIN-PREVIEW.GOGOCASH.CO")).toBe(true);
    expect(shouldUseAccessLogout("localhost")).toBe(false);
    expect(shouldUseAccessLogout("127.0.0.1")).toBe(false);
  });

  it("sanitizes callbackUrl when building the SSO exchange redirect path", () => {
    expect(buildAccessSsoRedirectPath("/users?page=2")).toBe(
      "/api/auth/access-sso?callbackUrl=%2Fusers%3Fpage%3D2",
    );
    expect(buildAccessSsoRedirectPath("https://evil.example/steal")).toBe(
      "/api/auth/access-sso?callbackUrl=%2Fdashboard",
    );
  });
});
