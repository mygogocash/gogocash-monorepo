// Admin access tokens for golden requests, signed exactly as
// AdminSessionService.issueTokens signs them (apps/api/src/admin/session/
// admin-session.service.ts:170-182, jsonwebtoken 9 HS256): the same header,
// the claims in the same order, iat and exp in whole seconds. Recording and
// replay mint the same bytes from the same spec, so no token is ever stored.
import { createHmac } from "node:crypto";

import type { GoldenAdminAuth } from "./fixture.ts";

/**
 * The fixed, public test secret the golden fixtures and the S1 authorization
 * matrix sign with (packages/workers-kernel/test/fixtures/README.md). Only a
 * recording's local API and a replay's Worker are configured with it.
 */
export const GOLDEN_ADMIN_SECRET = "test-admin-secret-do-not-use";
/** A second public test secret, for a token whose signature must not verify. */
const OTHER_SECRET = "golden-other-secret-do-not-use";
/** ADMIN_ACCESS_TTL in the API. */
const ACCESS_TTL_SECONDS = 900;

const base64url = (text: string) => Buffer.from(text, "utf8").toString("base64url");

export function mintAdminToken(auth: GoldenAdminAuth, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000) - (auth.issuedSecondsAgo ?? 60);
  const claims: Record<string, unknown> = {
    sub: auth.sub,
    typ: "admin_access",
    session_channel: auth.session_channel ?? "web",
    email: auth.email,
    username: auth.username,
    role: auth.role,
    session_version: auth.session_version ?? 0,
  };
  if (auth.session_generation !== undefined) claims.session_generation = auth.session_generation;
  claims.iat = iat;
  claims.exp = iat + (auth.ttlSeconds ?? ACCESS_TTL_SECONDS);
  const signingInput = `${base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${base64url(JSON.stringify(claims))}`;
  const secret = auth.secret === "other" ? OTHER_SECRET : GOLDEN_ADMIN_SECRET;
  return `${signingInput}.${createHmac("sha256", secret).update(signingInput).digest("base64url")}`;
}
