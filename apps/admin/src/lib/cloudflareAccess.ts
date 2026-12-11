import { createRemoteJWKSet, jwtVerify } from "jose";
import { NextResponse, type NextRequest } from "next/server";

import {
  isCloudflareWorkerRuntime,
  isRailwayRuntime,
} from "@/lib/adminUpstreamSafety";

/**
 * Cloudflare Access gate at the admin origin.
 *
 * Access protects admin.gogocash.co at Cloudflare's edge, but the Railway
 * origin behind it is public: the generated `*.up.railway.app` service domain
 * serves the same app, and so does Railway's edge for anyone who pins
 * admin.gogocash.co to its IP (Railway holds a valid certificate for it). Both
 * reached NextAuth's sign-in without passing Access (2026-10-17).
 *
 * Access adds a signed application token to every request it lets through, in
 * the `Cf-Access-Jwt-Assertion` header. Verifying it here — signature against
 * the team's published keys, issuer, audience, expiry — makes the origin
 * answer only requests that really came through Access, whatever hostname or
 * IP they used.
 *
 * - `CF_ACCESS_TEAM_DOMAIN` — `https://<team>.cloudflareaccess.com`
 * - `CF_ACCESS_AUD` — the Access application's AUD tag; comma-separated when
 *   one service sits behind more than one Access application.
 *
 * On Railway the gate fails closed: without both values the admin answers 503
 * and `/api/health` reports an error, so a deploy missing them fails its health
 * check and Railway keeps the previous deployment. Off Railway (local dev, e2e)
 * the gate is off unless configured.
 */

export const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";

/** Railway's deploy health check. It reaches the container without Access. */
export const ADMIN_HEALTH_PATH = "/api/health";

// Signed Access tokens are a few hundred to a couple of thousand characters.
// Anything larger is refused before it reaches signature verification.
const MAX_ACCESS_JWT_LENGTH = 8192;
const AUD_TAG_PATTERN = /^[0-9a-f]{64}$/;
const ACCESS_TEAM_SUFFIX = ".cloudflareaccess.com";

export type AccessGateConfig =
  | { mode: "off" }
  | { mode: "misconfigured"; reason: string }
  | { mode: "enforce"; teamDomain: string; audiences: string[] };

type AccessGateEnv = Record<string, string | undefined>;

function parseTeamDomain(value: string): string | null {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      !hostname.endsWith(ACCESS_TEAM_SUFFIX) ||
      hostname === ACCESS_TEAM_SUFFIX.slice(1)
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function resolveAccessGateConfig(
  env: AccessGateEnv = process.env,
): AccessGateConfig {
  const rawTeam = env.CF_ACCESS_TEAM_DOMAIN?.trim() ?? "";
  const rawAud = env.CF_ACCESS_AUD?.trim() ?? "";

  if (!rawTeam && !rawAud) {
    if (isRailwayRuntime(env as NodeJS.ProcessEnv)) {
      return {
        mode: "misconfigured",
        reason:
          "CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are required on Railway",
      };
    }
    if (isCloudflareWorkerRuntime(env as NodeJS.ProcessEnv)) {
      return {
        mode: "misconfigured",
        reason:
          "CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are required on Cloudflare Workers",
      };
    }
    return { mode: "off" };
  }

  const teamDomain = parseTeamDomain(rawTeam);
  if (!teamDomain) {
    return {
      mode: "misconfigured",
      reason:
        "CF_ACCESS_TEAM_DOMAIN must be https://<team>.cloudflareaccess.com",
    };
  }

  const audiences = rawAud
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean);
  if (
    audiences.length === 0 ||
    !audiences.every((tag) => AUD_TAG_PATTERN.test(tag))
  ) {
    return {
      mode: "misconfigured",
      reason: "CF_ACCESS_AUD must be one or more 64-hex Access AUD tags",
    };
  }

  return { mode: "enforce", teamDomain, audiences };
}

// One key set per team origin for the life of the process. jose caches the
// keys and refetches when a token names a kid it has not seen, which is how
// Cloudflare's key rotation is picked up.
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function keySetFor(teamDomain: string) {
  let keySet = keySets.get(teamDomain);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    keySets.set(teamDomain, keySet);
  }
  return keySet;
}

// jose error codes that mean "this token is not acceptable". Anything else —
// timeouts, network failures, an unreadable key set — means the keys could not
// be checked, which is our failure, not the caller's.
const TOKEN_REJECTION_CODES = new Set([
  "ERR_JWT_EXPIRED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWT_INVALID",
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
  "ERR_JOSE_ALG_NOT_ALLOWED",
  "ERR_JOSE_NOT_SUPPORTED",
]);

function plain(status: 403 | 503, body: string): NextResponse {
  return new NextResponse(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "content-type": "text/plain",
      "content-security-policy": "frame-ancestors 'none'",
    },
  });
}

let reportedMisconfiguration = false;

const ACCESS_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * True only for a human interactive Cloudflare Access token carrying an email
 * claim without a service-token `common_name`.
 */
export function isHumanAccessPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as { email?: unknown; common_name?: unknown };
  if (
    typeof record.common_name === "string" &&
    record.common_name.trim().length > 0
  ) {
    return false;
  }
  if (typeof record.email !== "string") return false;
  const email = record.email.trim().toLowerCase();
  return ACCESS_EMAIL_PATTERN.test(email) && email.length <= 254;
}

export type AccessGateVerification =
  | { denial: NextResponse }
  | { denial: null; mode: "off" }
  | { denial: null; mode: "enforce"; isHuman: boolean; email: string | null };

/**
 * Verifies the Cloudflare Access assertion and also reports whether the
 * verified identity is a human interactive login (vs a CI service token).
 */
export async function verifyAccessGate(
  req: Pick<NextRequest, "headers"> | { headers: Pick<Headers, "get"> },
  config: AccessGateConfig = resolveAccessGateConfig(),
): Promise<AccessGateVerification> {
  if (config.mode === "off") return { denial: null, mode: "off" };

  if (config.mode === "misconfigured") {
    if (!reportedMisconfiguration) {
      reportedMisconfiguration = true;
      console.error(`[access-gate] refusing all requests: ${config.reason}`);
    }
    return { denial: plain(503, "Service Unavailable") };
  }

  const token = req.headers.get(ACCESS_JWT_HEADER)?.trim();
  if (!token || token.length > MAX_ACCESS_JWT_LENGTH) {
    return { denial: plain(403, "Forbidden") };
  }

  try {
    const { payload } = await jwtVerify(token, keySetFor(config.teamDomain), {
      algorithms: ["RS256"],
      issuer: config.teamDomain,
      audience: config.audiences,
    });
    const isHuman = isHumanAccessPayload(payload);
    const email =
      isHuman && typeof payload.email === "string"
        ? payload.email.trim().toLowerCase()
        : null;
    return { denial: null, mode: "enforce", isHuman, email };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && TOKEN_REJECTION_CODES.has(code)) {
      return { denial: plain(403, "Forbidden") };
    }
    console.error(
      `[access-gate] could not verify an Access token: ${
        typeof code === "string" ? code : "unknown error"
      }`,
    );
    return { denial: plain(503, "Service Unavailable") };
  }
}

/**
 * `null` when the request may proceed; otherwise the response to send.
 * 403 when the request did not come through Access, 503 when the gate cannot
 * decide (missing settings, Cloudflare's keys unreachable).
 */
export async function accessGateDenial(
  req: NextRequest,
  config: AccessGateConfig = resolveAccessGateConfig(),
): Promise<NextResponse | null> {
  const result = await verifyAccessGate(req, config);
  return result.denial;
}
