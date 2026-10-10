import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";

import {
  ADMIN_EXPIRED,
  ADMIN_INVALID,
  ADMIN_MCP_OFF,
  ADMIN_NATIVE_OFF,
  ADMIN_TOKEN_NOT_FOUND,
  MEMBER_EXPIRED,
  MEMBER_MISSING_TOKEN,
  REFRESH_INVALID,
  TEMP_INVALID,
  verifyAdminAccess,
  verifyMemberAccess,
  verifyMemberRefresh,
  verifyOtpTempToken,
} from "../src/nest-claims.ts";

// Cases mirror apps/api/src/auth/firebase-auth.guard.backend-token.spec.ts and
// apps/api/src/admin/jwt-auth-admin.guard.spec.ts, signed with the real
// jsonwebtoken the API uses.
const MEMBER_SECRET = "synthetic-member-secret";
const ADMIN_SECRET = "synthetic-admin-secret";
const NOW = 1_800_000_000_000;
const USER = "66f000000000000000000001";
const ADMIN = "66f0000000000000000000aa";

const memberToken = (claims: object, secret = MEMBER_SECRET) =>
  jwt.sign({ iat: NOW / 1000 - 10, exp: NOW / 1000 + 3600, ...claims }, secret, { noTimestamp: true });
const bearer = (token: string) => `Bearer ${token}`;

describe("verifyMemberAccess (FirebaseAuthGuard, backend-token path)", () => {
  it("given a genuine access token > then the next step is the user's session_version, with sub = the trimmed userId", async () => {
    const decision = await verifyMemberAccess(bearer(memberToken({ userId: ` ${USER} `, session_version: 4 })), MEMBER_SECRET, NOW);
    expect(decision).toMatchObject({ decision: "needs_db", needs: "users.session_version", userId: USER, sessionVersion: 4 });
    expect(decision.decision === "needs_db" && decision.claims.sub).toBe(USER);
  });

  it("given a legacy token with no session_version, or a malformed one > then it reads as 0", async () => {
    for (const session_version of [undefined, -1, 1.5, "3", null]) {
      const decision = await verifyMemberAccess(bearer(memberToken({ userId: USER, session_version })), MEMBER_SECRET, NOW);
      expect(decision).toMatchObject({ decision: "needs_db", sessionVersion: 0 });
    }
  });

  it("given an OTP temp token, a refresh token, any typ, no userId or a blank one > then 401 with the API's message", async () => {
    for (const claims of [
      { email: "a@example.test", typ: "otp", type: "otp_verified" },
      { userId: USER, typ: "refresh" },
      { userId: USER, typ: "access" },
      { firebaseId: "uid-1" },
      { userId: "   " },
      { userId: 42 },
    ]) {
      expect(await verifyMemberAccess(bearer(memberToken(claims)), MEMBER_SECRET, NOW)).toEqual({
        decision: "unauthorized",
        status: 401,
        message: MEMBER_EXPIRED,
      });
    }
  });

  it("given typ null > then it is still an access token, as in the guard", async () => {
    expect((await verifyMemberAccess(bearer(memberToken({ userId: USER, typ: null })), MEMBER_SECRET, NOW)).decision).toBe("needs_db");
  });

  it("given an expired, foreign or non-JWT bearer > then the guard's next stop is Firebase, not a 401", async () => {
    for (const token of [memberToken({ userId: USER, exp: NOW / 1000 - 1 }), memberToken({ userId: USER }, "other-secret"), "firebase-id-token"]) {
      expect(await verifyMemberAccess(bearer(token), MEMBER_SECRET, NOW)).toEqual({ decision: "firebase_path", token });
    }
  });

  it("given the header shapes the guard splits on one space > then the same outcome", async () => {
    const token = memberToken({ userId: USER });
    expect(await verifyMemberAccess(undefined, MEMBER_SECRET, NOW)).toMatchObject({ message: MEMBER_MISSING_TOKEN });
    expect(await verifyMemberAccess("bearer " + token, MEMBER_SECRET, NOW)).toMatchObject({ message: MEMBER_MISSING_TOKEN });
    expect(await verifyMemberAccess("Bearer  " + token, MEMBER_SECRET, NOW)).toMatchObject({ message: MEMBER_MISSING_TOKEN });
    // Fields after the token are ignored.
    expect((await verifyMemberAccess(`Bearer ${token} trailing`, MEMBER_SECRET, NOW)).decision).toBe("needs_db");
  });
});

describe("verifyMemberRefresh and verifyOtpTempToken (AuthService)", () => {
  it("given a refresh token > then the next step is the user row; anything else is the refresh 401", async () => {
    expect(await verifyMemberRefresh(memberToken({ userId: USER, typ: "refresh", session_version: 2 }), MEMBER_SECRET, NOW)).toMatchObject({
      decision: "needs_db",
      userId: USER,
      sessionVersion: 2,
    });
    for (const token of [memberToken({ userId: USER }), memberToken({ typ: "refresh" }), memberToken({ userId: USER, typ: "refresh" }, "other"), "x"]) {
      expect(await verifyMemberRefresh(token, MEMBER_SECRET, NOW)).toMatchObject({ status: 401, message: REFRESH_INVALID });
    }
  });

  it("given the OTP temp token > then its email; only type otp_verified counts", async () => {
    expect(await verifyOtpTempToken(memberToken({ email: "a@example.test", typ: "otp", type: "otp_verified" }), MEMBER_SECRET, NOW)).toEqual({
      decision: "ok",
      email: "a@example.test",
    });
    for (const token of [memberToken({ email: "a@example.test", typ: "otp_verified" }), memberToken({ userId: USER }), "x"]) {
      expect(await verifyOtpTempToken(token, MEMBER_SECRET, NOW)).toMatchObject({ status: 401, message: TEMP_INVALID });
    }
  });
});

describe("verifyAdminAccess (AuthAdminGuard)", () => {
  const adminToken = (claims: object, secret = ADMIN_SECRET) =>
    bearer(jwt.sign({ exp: NOW / 1000 + 900, typ: "admin_access", session_channel: "web", sub: ADMIN, ...claims }, secret, { noTimestamp: true }));
  const env = {
    ADMIN_NATIVE_SESSION_ENABLED: "true",
    ADMIN_NATIVE_SESSION_GENERATION: " gen-2 ",
    ADMIN_MCP_SESSION_ENABLED: "true",
    ADMIN_MCP_SESSION_GENERATION: "mcp-1",
  };

  it("given a web access token > then the next step is the admin row", async () => {
    expect(await verifyAdminAccess(adminToken({ session_version: 3 }), ADMIN_SECRET, env, NOW)).toMatchObject({
      decision: "needs_db",
      needs: "useradmins.session_version",
      adminId: ADMIN,
      channel: "web",
      sessionVersion: 3,
    });
  });

  it("given no bearer, a bad signature or an expired token > then the guard's two messages", async () => {
    expect(await verifyAdminAccess(undefined, ADMIN_SECRET, env, NOW)).toMatchObject({ message: ADMIN_TOKEN_NOT_FOUND });
    expect(await verifyAdminAccess("bearer x", ADMIN_SECRET, env, NOW)).toMatchObject({ message: ADMIN_TOKEN_NOT_FOUND });
    expect(await verifyAdminAccess(adminToken({}, "other"), ADMIN_SECRET, env, NOW)).toMatchObject({ message: ADMIN_EXPIRED });
    expect(await verifyAdminAccess(adminToken({ exp: NOW / 1000 }), ADMIN_SECRET, env, NOW)).toMatchObject({ message: ADMIN_EXPIRED });
  });

  it("given a refresh token, an untyped legacy bearer, an unknown typ or channel, or a bad sub > then no longer valid", async () => {
    for (const claims of [
      { typ: "admin_refresh" },
      { typ: undefined },
      { typ: "admin" },
      { session_channel: "mobile" },
      { session_channel: undefined },
      { sub: "not-an-object-id" },
      { sub: 12345 },
      { sub: undefined },
    ]) {
      expect(await verifyAdminAccess(adminToken(claims), ADMIN_SECRET, env, NOW)).toMatchObject({ status: 401, message: ADMIN_INVALID });
    }
  });

  it("given native and MCP tokens > then their generation must match a switched-on environment", async () => {
    expect((await verifyAdminAccess(adminToken({ session_channel: "native", session_generation: "gen-2" }), ADMIN_SECRET, env, NOW)).decision).toBe("needs_db");
    expect(await verifyAdminAccess(adminToken({ session_channel: "native", session_generation: "gen-1" }), ADMIN_SECRET, env, NOW)).toMatchObject({ message: ADMIN_NATIVE_OFF });
    expect(
      await verifyAdminAccess(adminToken({ session_channel: "native", session_generation: "gen-2" }), ADMIN_SECRET, { ...env, ADMIN_NATIVE_SESSION_ENABLED: "TRUE" }, NOW),
    ).toMatchObject({ message: ADMIN_NATIVE_OFF });
    expect((await verifyAdminAccess(adminToken({ session_channel: "mcp", session_generation: "mcp-1" }), ADMIN_SECRET, env, NOW)).decision).toBe("needs_db");
    expect(
      await verifyAdminAccess(adminToken({ session_channel: "mcp", session_generation: "mcp-1" }), ADMIN_SECRET, { ...env, ADMIN_MCP_SESSION_GENERATION: "bad generation" }, NOW),
    ).toMatchObject({ message: ADMIN_MCP_OFF });
  });

  it("given a session_version the database can never match > then null, decided after the admin read", async () => {
    for (const session_version of ["0", -1, 1.5]) {
      expect(await verifyAdminAccess(adminToken({ session_version }), ADMIN_SECRET, env, NOW)).toMatchObject({ decision: "needs_db", sessionVersion: null });
    }
    expect(await verifyAdminAccess(adminToken({}), ADMIN_SECRET, env, NOW)).toMatchObject({ sessionVersion: 0 });
  });
});
