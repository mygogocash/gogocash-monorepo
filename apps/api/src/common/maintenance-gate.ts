import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';

/**
 * The write freeze for the move to the new database (#6406, Part 1).
 *
 * While `MAINTENANCE_WRITES_FROZEN_ENABLED` is exactly `1`, every request
 * whose method is not GET, HEAD or OPTIONS is answered 503 with one fixed
 * body, before any body parser, guard, pipe, interceptor or handler runs.
 * Nothing about the request is read except its method and the client header,
 * so a refused write cannot reach the database and cannot spend a member's
 * rate limit. Unset, empty, `0` or any other spelling (`true`, ` 1`) leaves
 * the middleware a strict no-op.
 *
 * What is refused: every POST, PUT, PATCH and DELETE, and any other method
 * that is not a read. That includes sign-in and token refresh (a write to a
 * session row), partner callbacks and webhooks, admin writes, and the POSTs
 * that only read (`/withdraw/check`, `/withdraw/coupons/lookup`, `/withdraw/preview-fee`,
 * `/golink/preview`): the gate decides by method, not by what a handler does.
 * Reads pass. A GET handler that writes is not caught by a method check. A
 * heuristic scan (not a proof) found these: the partner postbacks in
 * `accesstrade`, `involve` and `optimise` that arrive as GET, and several GET
 * routes in `tasks.controller.ts` that change conversions. They stay open here
 * and need a decision of their own before the freeze.
 *
 * The answer is written here, not thrown, so it does not depend on the
 * allowed-code list of `SanitisedExceptionFilter`. The code is written once
 * in the API and once in the app, each pinned by a test; it is not in
 * `packages/contracts`.
 */

export const MAINTENANCE_WRITES_FROZEN_ENV =
  'MAINTENANCE_WRITES_FROZEN_ENABLED';
export const MAINTENANCE_WRITES_PAUSED_CODE = 'MAINTENANCE_WRITES_PAUSED';
/** The English wording the founder approved on #6406. */
export const MAINTENANCE_WRITES_PAUSED_MESSAGE =
  'GoGoCash is moving to a faster system. You can still browse. Saving changes and signing in are paused for a short time. Please try again soon.';
/** A client that retries goes back at most once a minute during a short freeze. */
export const MAINTENANCE_RETRY_AFTER_SECONDS = 60;

/** The spellings the switch names; the boot line shows (invalid) for others. */
const MAINTENANCE_WRITES_SPELLINGS = ['1', '0'];
const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);
/** `platform/version`, as the app sends it (`X-GoGoCash-Client`). */
const CLIENT_HEADER = /^[A-Za-z0-9_-]{1,24}\/[A-Za-z0-9._+-]{1,24}$/;

const logger = new Logger('MaintenanceGate');

/** Only the literal `1` turns the freeze on. Anything else is off. */
export function isMaintenanceWritesFrozen(
  raw: string | undefined = process.env[MAINTENANCE_WRITES_FROZEN_ENV],
): boolean {
  return raw === '1';
}

/** The boot-line word: `on`, `off`, or `off(invalid)` for an unknown spelling. */
export function maintenanceWritesState(raw: string | undefined): string {
  // `raw === '1'`, not the helper: an undefined argument would read the live env.
  const state = raw === '1' ? 'on' : 'off';
  return raw === undefined ||
    raw === '' ||
    MAINTENANCE_WRITES_SPELLINGS.includes(raw)
    ? state
    : `${state}(invalid)`;
}

/** True for every method that is not a read. A missing method counts as a write. */
export function isFrozenWriteMethod(method: string | undefined): boolean {
  return !READ_METHODS.has((method ?? '').toUpperCase());
}

function clientOf(req: Request): string {
  const raw = req.headers['x-gogocash-client'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && CLIENT_HEADER.test(value)
    ? value
    : 'unknown';
}

/**
 * The middleware. `allowedOrigins` is the same set `enableCors` uses, so a
 * browser on an allowed origin can read the 503 and `Retry-After`. The gate
 * runs before the body parsers, which come before `enableCors`, so it sets
 * those headers itself.
 */
function maintenanceWritesGate(
  allowedOrigins: ReadonlySet<string>,
  readSwitch: () => string | undefined = () =>
    process.env[MAINTENANCE_WRITES_FROZEN_ENV],
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (
      !isMaintenanceWritesFrozen(readSwitch()) ||
      !isFrozenWriteMethod(req.method)
    ) {
      next();
      return;
    }
    // The header value is the allow-set's own entry, never the string the
    // request sent, so no request input reaches a CORS header.
    let origin: string | undefined;
    for (const allowed of allowedOrigins) {
      if (allowed === req.headers.origin) {
        origin = allowed;
        break;
      }
    }
    if (origin !== undefined) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
      res.append('Vary', 'Origin');
    }
    // Method and client only: no path, query, header value or body.
    logger.warn(
      `write refused during the freeze method=${String(req.method).toUpperCase()} client=${clientOf(req)}`,
    );
    res.setHeader('Retry-After', String(MAINTENANCE_RETRY_AFTER_SECONDS));
    res.setHeader('Cache-Control', 'no-store');
    res.status(503).json({
      statusCode: 503,
      code: MAINTENANCE_WRITES_PAUSED_CODE,
      message: MAINTENANCE_WRITES_PAUSED_MESSAGE,
    });
  };
}

/** main.ts calls this before `registerApiBodyParsers`. */
export function registerMaintenanceWritesGate(
  app: Pick<NestExpressApplication, 'use'>,
  allowedOrigins: ReadonlySet<string>,
): void {
  app.use(maintenanceWritesGate(allowedOrigins));
}
