import { IsString, MaxLength, MinLength } from 'class-validator';

const CF_ACCESS_TEAM_DOMAIN_FLAG = 'CF_ACCESS_TEAM_DOMAIN';
const CF_ACCESS_AUD_FLAG = 'CF_ACCESS_AUD';

const ACCESS_TEAM_SUFFIX = '.cloudflareaccess.com';
const AUD_TAG_PATTERN = /^[0-9a-f]{64}$/;

export type AdminWebAccessJwtConfig = {
  jwksUrl: string;
  issuer: string;
  audiences: [string, ...string[]];
};

function parseAccessTeamOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname !== '/' ||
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

/**
 * Configuration for verifying human Cloudflare Access JWTs on the admin web
 * SSO exchange and self-service access-request routes. Fails closed when either
 * env var is unset or malformed.
 */
export function adminWebAccessJwtConfig(
  env: Record<string, string | undefined> = process.env,
): AdminWebAccessJwtConfig | null {
  const rawTeam = String(env[CF_ACCESS_TEAM_DOMAIN_FLAG] ?? '').trim();
  const rawAud = String(env[CF_ACCESS_AUD_FLAG] ?? '').trim();
  if (!rawTeam || !rawAud) return null;

  const issuer = parseAccessTeamOrigin(rawTeam);
  if (!issuer) return null;

  const parsedAudiences = rawAud
    .split(',')
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean);
  if (
    parsedAudiences.length === 0 ||
    !parsedAudiences.every((tag) => AUD_TAG_PATTERN.test(tag))
  ) {
    return null;
  }

  return {
    jwksUrl: `${issuer}/cdn-cgi/access/certs`,
    issuer,
    audiences: [parsedAudiences[0], ...parsedAudiences.slice(1)],
  };
}

export class AdminAccessExchangeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(8192)
  accessToken!: string;
}
