import { createHash, timingSafeEqual } from 'crypto';

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';

/** Proves a request came from the admin server (FE-1, decision 05). */
const ADMIN_FORWARDER_HEADER = 'x-admin-forwarder';

/** Set on every Railway or Cloudflare Containers service, so any means the API is deployed. */
const DEPLOYED_RUNTIME_MARKERS = [
  'RAILWAY_ENVIRONMENT',
  'RAILWAY_ENVIRONMENT_NAME',
  'RAILWAY_SERVICE_NAME',
  'RAILWAY_PROJECT_ID',
  'CLOUDFLARE_APPLICATION_ID',
] as const;

/**
 * True when the request presents the forwarder secret. Only the first value of
 * a repeated header is read. Both sides are trimmed and compared as SHA-256
 * digests, so the comparison is constant-time whatever their lengths.
 */
export function presentsAdminForwarderSecret(
  h?: Record<string, string | string[] | undefined>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const expected = env.ADMIN_FORWARDER_SECRET?.trim();
  const raw = h?.[ADMIN_FORWARDER_HEADER];
  const presented = (Array.isArray(raw) ? raw[0] : raw)?.toString().trim();
  if (!expected || !presented) return false;
  const d = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(d(presented), d(expected));
}

/**
 * The secret may be unset only where nothing is deployed: outside production
 * and off Railway, so local development and the unit tests run without it.
 */
function adminForwarderMayBeUnset(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.NODE_ENV === 'production') return false;
  return !DEPLOYED_RUNTIME_MARKERS.some((name) => Boolean(env[name]?.trim()));
}

/**
 * Why this deploy cannot safely serve admin sign-in: on Railway or in
 * production the forwarder secret is required. Null when the secret is set, or
 * when it may be unset (local development, unit tests). Never includes a value.
 */
export function adminForwarderSecretProblem(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (env.ADMIN_FORWARDER_SECRET?.trim()) return null;
  if (adminForwarderMayBeUnset(env)) return null;
  return 'ADMIN_FORWARDER_SECRET is not set';
}

/**
 * Layer 0 on the four pre-auth admin routes (decision 05): POST /admin/login,
 * /admin/accept-invite, /admin/forgot-password and /admin/reset-password. It
 * runs before RateLimitGuard, so a refused call never touches the Mongo-backed
 * budget.
 */
@Injectable()
export class AdminForwarderGuard implements CanActivate {
  private readonly logger = new Logger(AdminForwarderGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      method?: string;
      route?: { path?: string };
      headers?: Record<string, string | string[] | undefined>;
    }>();

    if (!process.env.ADMIN_FORWARDER_SECRET?.trim()) {
      if (adminForwarderMayBeUnset()) return true;
      this.logger.error(
        'ADMIN_FORWARDER_SECRET is not set: refusing admin pre-auth route',
      );
      throw this.refusal();
    }
    if (presentsAdminForwarderSecret(req.headers)) return true;
    if (req.headers?.[ADMIN_FORWARDER_HEADER] !== undefined) {
      // The route only: never the presented value, its length or a hash.
      this.logger.warn(
        `admin forwarder mismatch on ${req.method} ${req.route?.path ?? 'unknown'}`,
      );
    }
    throw this.refusal();
  }

  private refusal(): ForbiddenException {
    return new ForbiddenException({
      code: 'ADMIN_FORWARDER_REQUIRED',
      message:
        'Admin sign-in, invites and password resets are only available through the GoGoCash admin site.',
    });
  }
}
