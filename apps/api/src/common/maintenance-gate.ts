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
 * Reads pass, with one exception. A GET handler that writes is not caught by
 * a method check, so the gate also refuses the named list
 * `MAINTENANCE_REFUSED_GET_ROUTES` (#6406 Part 2, the founder's decision of 15
 * Nov 2026). A scan spec classifies every GET handler that can write, and
 * fails when a new one is in none of the classes, so the list cannot go stale
 * silently. The callbacks that arrive as GET from outside (the partner
 * postbacks, the impact postback and the AdMob callback `/ads/rewarded/ssv`)
 * are not in the list: the callback hold of #6428 holds them, so that none is
 * lost (founder decision 2A).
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

export type MaintenanceRefusedGetRoute = {
  /** The route as the controller declares it, with no prefix: `:name` is a parameter. */
  path: string;
  /** `Controller.method`, so the scan spec can find the handler. */
  handler: string;
  /** What the handler writes, and why a GET does it. */
  why: string;
  ticket: string;
};

/**
 * The GET routes that write, refused (503, same answer) while the switch is
 * on. The app has no global prefix and no version prefix, so the path is the
 * controller path plus the method path. A HEAD to a listed route is refused
 * too, because Express answers a HEAD with the GET handler.
 *
 * `/auth/siwe-nonce` is a step of wallet sign-in. Refusing it stops that
 * sign-in during the freeze, which is consistent: the POST sign-in routes are
 * already refused by Part 1.
 */
export const MAINTENANCE_REFUSED_GET_ROUTES: ReadonlyArray<MaintenanceRefusedGetRoute> =
  [
    {
      path: '/tasks/update-offers/:id',
      handler: 'TasksController.updateOffers',
      why: 'runs the offer sync by hand: writes offers and brands',
      ticket: '#6406',
    },
    {
      path: '/tasks/update-points/:id',
      handler: 'TasksController.updatePoints',
      why: 'awards points for approved conversions',
      ticket: '#6406',
    },
    {
      path: '/tasks/update-conversions/:id',
      handler: 'TasksController.updateConversions',
      why: 'pulls partner conversions and upserts them',
      ticket: '#6406',
    },
    {
      path: '/tasks/update-conversions-reward/:id',
      handler: 'TasksController.addConversionReward',
      why: 'adds quest rewards for conversions',
      ticket: '#6406',
    },
    {
      path: '/tasks/update-conversions-paid-to-approved/:id',
      handler: 'TasksController.changeConversionPaid',
      why: 'changes the payment status of conversions',
      ticket: '#6406',
    },
    {
      path: '/tasks/update-status-conversions-is-pending/:id',
      handler: 'TasksController.updateStatusConversionIsPending',
      why: 'pulls pending conversions and upserts them',
      ticket: '#6406',
    },
    {
      path: '/tasks/get-spacial-point-next-round/:id',
      handler: 'TasksController.getSpacialPointNextRound',
      why: 'pays out a quest round and writes the manifest',
      ticket: '#6406',
    },
    {
      path: '/tasks/reconcile-conversions/:id',
      handler: 'TasksController.reconcileConversions',
      why: 'pulls Involve history and upserts conversions',
      ticket: '#6406',
    },
    {
      path: '/point/save-points',
      handler: 'PointController.savePoint',
      why: 'superadmin runs the points job by hand',
      ticket: '#6406',
    },
    {
      path: '/involve',
      handler: 'InvolveController.findAll',
      why: 'superadmin GET that runs the Involve offer sync',
      ticket: '#6406',
    },
    {
      path: '/auth/siwe-nonce',
      handler: 'AuthController.siweNonce',
      why: 'inserts a wallet sign-in nonce row; a step of sign-in, whose POST routes are already refused',
      ticket: '#6406',
    },
    {
      path: '/user/rating',
      handler: 'UserRatingController.getRating',
      why: 'refreshes the member rating and its audit row on a read',
      ticket: '#6406',
    },
    {
      path: '/commerce/cart',
      handler: 'CommerceController.getCart',
      why: 'creates the active cart row on first read',
      ticket: '#6406',
    },
    {
      path: '/customer-billing/gogopass',
      handler: 'CustomerBillingController.getGoGoPassStatus',
      why: 'assigns the RevenueCat app user id on first read',
      ticket: '#6406',
    },
    {
      path: '/go/:code',
      handler: 'SponsorGoController.redirect',
      why: 'records a sponsor click and mints a link before the redirect',
      ticket: '#6406',
    },
  ];

type PathPart = { literal: string } | { param: true };

/** Only literals and `:name` are supported; anything else is a mistake in the list. */
function compilePath(path: string): PathPart[] {
  if (!/^\/[A-Za-z0-9_\-/:]*$/.test(path)) {
    throw new Error(`unsupported path pattern ${path}`);
  }
  return path
    .split('/')
    .filter((part) => part !== '')
    .map((part): PathPart =>
      part.startsWith(':') ? { param: true } : { literal: part.toLowerCase() },
    );
}

const REFUSED_GET_PATTERNS: ReadonlyArray<PathPart[]> =
  MAINTENANCE_REFUSED_GET_ROUTES.map((route) => compilePath(route.path));

function splitPath(path: string): string[] {
  return path
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part !== '')
    .map((part) => part.toLowerCase());
}

function resolveDots(parts: string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out;
}

/**
 * The shapes one raw request URL can take at the router. The gate runs
 * before the router and must refuse whatever the router would send to a
 * listed handler, so it errs toward refusing: it cuts the query and the
 * fragment, drops an absolute-form scheme and host, treats a backslash as a
 * slash, collapses repeated and trailing slashes, ignores case (Express's
 * default), and tries the path as sent and with its percent escapes decoded,
 * each with and without dot segments resolved. A path that matches only after
 * such a change is a 404 or the listed route itself, never another read route.
 */
function pathShapes(rawUrl: string): string[][] {
  let path = rawUrl;
  const cut = path.search(/[?#]/);
  if (cut !== -1) path = path.slice(0, cut);
  if (!path.startsWith('/')) {
    path = path.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*/, '');
  }
  const forms = [path];
  try {
    const decoded = decodeURIComponent(path);
    if (decoded !== path) forms.push(decoded);
  } catch {
    // A malformed escape: the raw form is still checked.
  }
  return forms.flatMap((form) => {
    const parts = splitPath(form);
    return [parts, resolveDots(parts)];
  });
}

/** True when the URL's path is one of the listed GET routes. */
export function isRefusedGetRoute(rawUrl: string | undefined): boolean {
  if (typeof rawUrl !== 'string') return false;
  const shapes = pathShapes(rawUrl);
  return REFUSED_GET_PATTERNS.some((pattern) =>
    shapes.some(
      (parts) =>
        parts.length === pattern.length &&
        pattern.every(
          (part, i) => 'param' in part || part.literal === parts[i],
        ),
    ),
  );
}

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

/** A GET or HEAD to a listed route. OPTIONS never writes and is never refused. */
function isRefusedGetRead(req: Request): boolean {
  const method = String(req.method).toUpperCase();
  return (
    (method === 'GET' || method === 'HEAD') &&
    isRefusedGetRoute(req.originalUrl ?? req.url)
  );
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
    // Switch off: one check, then straight through.
    if (!isMaintenanceWritesFrozen(readSwitch())) {
      next();
      return;
    }
    if (!isFrozenWriteMethod(req.method) && !isRefusedGetRead(req)) {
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
