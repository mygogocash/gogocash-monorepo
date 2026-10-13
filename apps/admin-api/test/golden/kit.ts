// What the W1 S2 read lanes' golden suites share (packages/api-contract-golden,
// README "Recording"): documents written with the mongodb driver's BSON
// classes, turned into the canonical EJSON a suite stores, the admin
// identities the requests sign as, and the Nest settings of a session-channel
// suite. Deterministic by construction: no clock, no Intl, no randomness, so a
// suite always equals its recording's documents.
//
// The recorder imports suites under Node's own type stripping
// (bin/record.ts), so this file and every suite import only mongodb, this
// kit, JSON data and types: never src/ or the kernel.
import { BSON, Int32, ObjectId } from "mongodb";

import type { GoldenAdminAuth } from "../../../../packages/api-contract-golden/src/index.ts";

/**
 * Nest's settings for a suite whose requests use the native or MCP channel, or
 * maintenance mode: both sessions on with the S1 matrix's generations, and
 * maintenance on (a GET passes it).
 */
export const SESSION_AND_MAINTENANCE_ENV: Readonly<Record<string, string>> = {
  ADMIN_MCP_SESSION_ENABLED: "true",
  ADMIN_MCP_SESSION_GENERATION: "mcp-gen-1",
  ADMIN_NATIVE_SESSION_ENABLED: "true",
  ADMIN_NATIVE_SESSION_GENERATION: "native-gen-1",
  MAINTENANCE_MODE_ENABLED: "1",
};

/** A document as canonical EJSON: every BSON type kept (an Int32 stays an Int32, a Symbol a Symbol). */
export function ejson(document: Record<string, unknown>): Record<string, unknown> {
  return BSON.EJSON.serialize(document, { relaxed: false }) as Record<string, unknown>;
}

/**
 * A useradmins document as Mongoose writes one, as canonical EJSON: `_id`, a
 * synthetic email and password, a username, session_version as an Int32 (0
 * unless given), then `fields` (role, scope, ...). A field left out of
 * `fields` is missing from the document; pass `role: null` for a stored null.
 */
export function adminDocument(idHex: string, fields: Record<string, unknown> & { readonly session_version?: number } = {}): Record<string, unknown> {
  const { session_version: sessionVersion = 0, ...rest } = fields;
  return ejson({
    _id: new ObjectId(idHex),
    email: `admin-${idHex}@example.test`,
    password: "synthetic-not-a-hash",
    username: `admin-${idHex}`,
    session_version: new Int32(sessionVersion),
    ...rest,
  });
}

/** A request's auth spec: a web-channel admin access token for `idHex` (session_version 0 unless given). */
export function signedAs(idHex: string, auth: Partial<GoldenAdminAuth> = {}): { readonly admin: GoldenAdminAuth } {
  return { admin: { sub: idHex, ...auth } };
}
