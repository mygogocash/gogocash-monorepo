import { createHash } from 'crypto';

import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { throwRateLimited } from './rate-limit.guard';
import {
  isThenable,
  rateLimitStoreFor,
  type RateLimitConsumeResult,
} from './rate-limit.store';

/**
 * #5706 L1: the calls one admin's browser agent may make to one read route
 * in any 60 seconds. It is the in-page WebMCP budget's figure
 * (`apps/admin/src/lib/webmcp/callBudget.ts`, pinned equal by the admin's
 * `toolRoleFloors.test.ts`), held here so it holds across tabs, page loads
 * and API replicas: the in-page budget lives in one page load of one tab,
 * and three tabs sent 60 calls to `/user` in a minute.
 */
export const WEBMCP_CALLS_PER_TOOL_PER_MINUTE = 20;

const WINDOW_MS = 60_000;

/** The `bucket` a 429 from this budget names. */
const WEBMCP_BUCKET = 'webmcp-admin';

type BudgetRequest = {
  route?: { path?: string };
  headers?: Record<string, string | string[] | undefined>;
  user?: { sub?: unknown };
};

/**
 * True when the request names an agent: `x-admin-agent` with any non-empty
 * value. The admin's in-page WebMCP client always sends `webmcp`; any other
 * spelling is budgeted too, because the header can only cost a request, never
 * buy it anything. The read log stores `via` for the exact value only.
 */
function namesAnAgent(headers: BudgetRequest['headers']): boolean {
  const value = headers?.[ADMIN_AGENT_HEADER];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first.trim() !== '';
}

/**
 * The admin the budget belongs to: a hash of `req.user.sub`, which
 * AuthAdminGuard sets from the database. With no admin (a guard order
 * mistake), every such call to the route shares one budget: fail safe,
 * never unlimited.
 */
function adminKey(user: BudgetRequest['user']): string {
  const sub = typeof user?.sub === 'string' ? user.sub.trim() : '';
  if (!sub) return 'unknown';
  return createHash('sha256').update(sub).digest('hex').slice(0, 24);
}

/**
 * #5706 L1: the admin WebMCP budget, in the API's rate-limit layer. On every
 * route behind a WebMCP read tool, after AuthAdminGuard and RolesGuard and
 * before the route's own RateLimitGuard (`webmcp-budget.routes.spec.ts`).
 *
 * - A request without `x-admin-agent` is a page read. It passes at once and
 *   spends nothing, so the operator's page never meets this budget.
 * - An agent request spends one call of its admin's budget for that route
 *   (one tool), 20 in any 60 seconds, in the store RateLimitGuard uses: Mongo
 *   in production, so every API replica shares it. The 21st is refused with
 *   429 `RATE_LIMITED`, bucket `webmcp-admin` and `Retry-After`, before the
 *   route's own limit, so a refused agent call spends none of the page's
 *   share of it.
 * - It grants nothing. It returns true or refuses; it never changes the
 *   request, the admin, their role or their country scope, and a role that
 *   RolesGuard refuses never reaches it.
 */
@Injectable()
export class WebMcpBudgetGuard implements CanActivate {
  private readonly logger = new Logger(WebMcpBudgetGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    const req = context.switchToHttp().getRequest<BudgetRequest>();
    if (!namesAnAgent(req.headers)) return true;

    // Local E2E only, as RateLimitGuard: never honoured in production.
    if (
      process.env.NODE_ENV !== 'production' &&
      process.env.E2E_DISABLE_RATE_LIMIT === '1'
    ) {
      return true;
    }

    const route = req.route?.path || context.getHandler().name;
    const key = `webmcp::${route}::admin:${adminKey(req.user)}`;
    const now = Date.now();
    const result = rateLimitStoreFor(this.reflector).tryConsume(
      key,
      now,
      WINDOW_MS,
      WEBMCP_CALLS_PER_TOOL_PER_MINUTE,
    );
    const decide = (consumed: RateLimitConsumeResult): true => {
      if (consumed.allowed) return true;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(((consumed.recent[0] ?? now) + WINDOW_MS - now) / 1000),
      );
      // The route only: no admin id or hash reaches the log.
      this.logger.warn(
        `webmcp budget hit ${route} (${consumed.recent.length}/${WEBMCP_CALLS_PER_TOOL_PER_MINUTE})`,
      );
      return throwRateLimited(context, retryAfterSeconds, WEBMCP_BUCKET);
    };
    return isThenable(result) ? result.then(decide) : decide(result);
  }
}
