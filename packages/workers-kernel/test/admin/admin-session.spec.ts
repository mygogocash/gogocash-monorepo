import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";

import { ADMIN_SESSION_UNAVAILABLE, adminRequestUser, type AdminRow, type AdminRowRead } from "../../src/admin/admin-session.ts";
import { sanitisedErrorBody } from "../../src/admin/envelope.ts";
import { NestHttpException } from "../../src/admin/nest-exception.ts";
import { ADMIN_INVALID, verifyAdminAccess } from "../../src/nest-claims.ts";
import { nestStringLiterals } from "./nest-source.ts";

// Cases follow apps/api/src/admin/jwt-auth-admin.guard.ts:182-241 and its spec.
const SECRET = "synthetic-admin-secret";
const NOW = 1_790_000_000_000;
const ADMIN = "66f0000000000000000000aa";

async function access(claims: object) {
  const token = jwt.sign({ exp: NOW / 1000 + 900, typ: "admin_access", session_channel: "web", sub: ADMIN, ...claims }, SECRET, { noTimestamp: true });
  const decision = await verifyAdminAccess(`Bearer ${token}`, SECRET, {}, NOW);
  if (decision.decision !== "needs_db") throw new Error(`expected needs_db, got ${decision.message}`);
  return decision;
}

const found = (row: Partial<AdminRow> = {}): AdminRowRead => ({ ok: true, row: { _id: ADMIN, email: "ops@example.test", username: "ops", role: "viewer", ...row } });

function refusal(run: () => unknown) {
  try {
    run();
    return null;
  } catch (error) {
    if (!(error instanceof NestHttpException)) throw error;
    return sanitisedErrorBody(error, "/admin/countries");
  }
}

describe("adminRequestUser (AuthAdminGuard after the admin read)", () => {
  it("given a failed read > then 503, even for a token whose version could never match", async () => {
    for (const claims of [{}, { session_version: "0" }, { session_version: -1 }]) {
      const decision = await access(claims);
      expect(refusal(() => adminRequestUser(decision, { ok: false }))).toEqual({
        statusCode: 503,
        message: ADMIN_SESSION_UNAVAILABLE,
        path: "/admin/countries",
      });
    }
  });

  it("given no admin row > then 401 no longer valid", async () => {
    const decision = await access({});
    expect(refusal(() => adminRequestUser(decision, { ok: true, row: null }))).toEqual({
      statusCode: 401,
      message: ADMIN_INVALID,
      path: "/admin/countries",
    });
  });

  it("given the token's and the row's session_version > then they must be strictly equal, absent reading 0 on both sides", async () => {
    const cases: [object, unknown, boolean][] = [
      [{}, undefined, true],
      [{}, null, true],
      [{}, 0, true],
      [{ session_version: 0 }, undefined, true],
      [{ session_version: 3 }, 3, true],
      [{ session_version: 0 }, -0, true],
      [{ session_version: 3 }, 4, false],
      [{ session_version: 4 }, 3, false],
      [{}, 1, false],
      [{ session_version: 1 }, undefined, false],
      [{ session_version: 0 }, "0", false],
      [{ session_version: "0" }, "0", false],
      [{ session_version: 1.5 }, 1.5, false],
      [{ session_version: -1 }, -1, false],
      [{ session_version: null }, null, true],
      [{ session_version: 2 ** 53 }, 2 ** 53, false],
    ];
    for (const [claims, stored, pass] of cases) {
      const decision = await access(claims);
      const outcome = refusal(() => adminRequestUser(decision, found({ session_version: stored })));
      expect(outcome, `${JSON.stringify(claims)} vs ${String(stored)}`).toEqual(pass ? null : { statusCode: 401, message: ADMIN_INVALID, path: "/admin/countries" });
    }
  });

  it("given a passing session > then request.user keeps the token's claims and takes identity, role and scope from the row", async () => {
    const decision = await access({
      sub: ` ${ADMIN.toUpperCase()} `,
      email: "old@example.test",
      role: "superadmin",
      scope: { kind: "hq" },
      permissions: ["banner:manage"],
      session_version: 2,
    });
    const user = adminRequestUser(
      decision,
      found({ _id: ADMIN.toUpperCase(), role: "editor", scope: { kind: "country", countryCodes: ["TH"] }, session_version: 2 }),
    );
    expect(user).toEqual({
      exp: NOW / 1000 + 900,
      typ: "admin_access",
      session_channel: "web",
      permissions: ["banner:manage"],
      sub: ADMIN,
      email: "ops@example.test",
      username: "ops",
      role: "editor",
      session_version: 2,
      scope: { kind: "country", countryCodes: ["TH"] },
    });
  });

  it("given a row without email, role or scope > then those keys are undefined and drop out of the JSON, even when the token had them", async () => {
    const decision = await access({ email: "old@example.test", role: "superadmin", scope: { kind: "country", countryCodes: ["VN"] } });
    const user = adminRequestUser(decision, { ok: true, row: { _id: ADMIN, username: "ops", role: null } });
    expect(JSON.parse(JSON.stringify(user))).toEqual({
      exp: NOW / 1000 + 900,
      typ: "admin_access",
      session_channel: "web",
      sub: ADMIN,
      username: "ops",
      role: null,
      session_version: 0,
    });
  });

  it("given the guard's source > then the 503 text is the API's", () => {
    expect(nestStringLiterals("admin/jwt-auth-admin.guard.ts")).toContain(ADMIN_SESSION_UNAVAILABLE);
    expect(nestStringLiterals("admin/jwt-auth-admin.guard.ts")).toContain(ADMIN_INVALID);
  });
});
