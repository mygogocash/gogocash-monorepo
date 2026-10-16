import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Cloudflare-hosted Admin MCP sessions.
 *
 * Access OAuth proves who is at the keyboard. This flag is the API kill
 * switch for exchanging that Access JWT into a short-lived admin access
 * token. Disabled unless ADMIN_MCP_SESSION_ENABLED is exactly "true" AND
 * ADMIN_MCP_SESSION_GENERATION is a valid non-empty generation. Rotating the
 * generation invalidates every MCP token minted under the old one.
 *
 * The Worker never receives JWT_ADMIN_SECRET. Tokens are minted here only.
 */

export const ADMIN_MCP_SESSION_FLAG = 'ADMIN_MCP_SESSION_ENABLED';
export const ADMIN_MCP_SESSION_GENERATION_FLAG = 'ADMIN_MCP_SESSION_GENERATION';
export const ADMIN_MCP_WRITES_FLAG = 'ADMIN_MCP_WRITES_ENABLED';
export const ADMIN_MCP_ACCESS_JWKS_URL_FLAG = 'ADMIN_MCP_ACCESS_JWKS_URL';
export const ADMIN_MCP_ACCESS_ISSUER_FLAG = 'ADMIN_MCP_ACCESS_ISSUER';
export const ADMIN_MCP_ACCESS_AUDIENCE_FLAG = 'ADMIN_MCP_ACCESS_AUDIENCE';

const ADMIN_MCP_SESSION_GENERATION_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

export function adminMcpSessionGeneration(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const generation = String(
    env[ADMIN_MCP_SESSION_GENERATION_FLAG] ?? '',
  ).trim();
  return ADMIN_MCP_SESSION_GENERATION_PATTERN.test(generation)
    ? generation
    : null;
}

/** Exact-string 'true' only. MCP catalog writes stay off until this is set. */
export function isAdminMcpWritesEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[ADMIN_MCP_WRITES_FLAG] === 'true';
}

/** Exact-string enable plus a valid generation; either missing value is OFF. */
export function isAdminMcpSessionEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    env[ADMIN_MCP_SESSION_FLAG] === 'true' &&
    adminMcpSessionGeneration(env) !== null
  );
}

export type AdminMcpAccessJwtConfig = {
  jwksUrl: string;
  issuer: string;
  audience: string;
};

export function adminMcpAccessJwtConfig(
  env: Record<string, string | undefined> = process.env,
): AdminMcpAccessJwtConfig | null {
  const jwksUrl = String(env[ADMIN_MCP_ACCESS_JWKS_URL_FLAG] ?? '').trim();
  const issuer = String(env[ADMIN_MCP_ACCESS_ISSUER_FLAG] ?? '').trim();
  const audience = String(env[ADMIN_MCP_ACCESS_AUDIENCE_FLAG] ?? '').trim();
  if (!jwksUrl || !issuer || !audience) return null;
  try {
    const parsed = new URL(jwksUrl);
    if (parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return { jwksUrl, issuer, audience };
}

/**
 * Access JWT in the request body. Bound so a megabyte of junk never reaches
 * JWKS verification. Signed Access tokens are a few hundred to a couple of
 * thousand characters.
 */
export class AdminMcpExchangeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(8192)
  accessToken!: string;
}
