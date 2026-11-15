import { createHash } from 'crypto';

import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { ADMIN_MCP_SESSION_CHANNEL } from 'src/admin/session/admin-session.service';
import { isMaintenanceWritesFrozen } from 'src/common/maintenance-gate';
import { isReadMethod, throwRateLimited } from './rate-limit.guard';
import {
  isThenable,
  rateLimitStoreFor,
  type RateLimitConsumeResult,
} from './rate-limit.store';

/**
 * #5706 L1: the calls one admin's agents may make to one read route in any
 * 60 seconds, held here so it holds across tabs, page loads and API
 * replicas: the in-page budget lives in one page load of one tab, and three
 * tabs sent 60 calls to `/user` in a minute.
 *
 * It is the in-page WebMCP budget's 20 (`apps/admin/src/lib/webmcp/callBudget.ts`)
 * plus 2 calls of headroom (#5706 review r1 L3). The page counts a call when
 * it sends it and the API when it arrives, so with equal figures a call that
 * arrived late was still in the API's minute when the page's 21st call
 * landed, and one tab that kept the page's budget got a 429. The admin's
 * `toolRoleFloors.test.ts` pins it above the page's figure by at most 2, and
 * at no more than half of each backing route's own limit.
 */
export const WEBMCP_CALLS_PER_TOOL_PER_MINUTE = 22;

const WINDOW_MS = 60_000;

/** The `bucket` a 429 from this budget names. */
const WEBMCP_BUCKET = 'webmcp-admin';

type BudgetRequest = {
  method?: string;
  route?: { path?: string };
  headers?: Record<string, string | string[] | undefined>;
  user?: { sub?: unknown; session_channel?: unknown };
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
 * True when the request comes from an agent: one that names itself with
 * `x-admin-agent`, or a remote Admin MCP session (#5706 review r1 L2). That
 * session sends no header; its channel is the signed token's
 * `session_channel`, which AuthAdminGuard checked and put on `req.user`, so
 * the client cannot talk its way out of the budget.
 */
function isAgentRequest(req: BudgetRequest): boolean {
  return (
    namesAnAgent(req.headers) ||
    req.user?.session_channel === ADMIN_MCP_SESSION_CHANNEL
  );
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
 * - An agent request is one with `x-admin-agent` or from a remote Admin MCP
 *   session (`isAgentRequest`). Any other request is a page read: it passes
 *   at once and spends nothing, so the operator's page never meets this
 *   budget.
 * - An agent request spends one call of its admin's budget for that route
 *   (one tool), 22 in any 60 seconds, shared by all of that admin's agents,
 *   in the store RateLimitGuard uses: Mongo in production, so every API
 *   replica shares it. The 23rd is refused with 429 `RATE_LIMITED`, bucket
 *   `webmcp-admin` and `Retry-After`, before the route's own limit, so a
 *   refused agent call spends none of the page's share of it.
 * - It bounds calls per minute, not calls at once: the in-page cap of 2 at
 *   once holds per tab (#5706 review r1 L1).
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
    if (!isAgentRequest(req)) return true;

    // Local E2E only, as RateLimitGuard: never honoured in production.
    if (
      process.env.NODE_ENV !== 'production' &&
      process.env.E2E_DISABLE_RATE_LIMIT === '1'
    ) {
      return true;
    }

    // #6406 decision 3A: while the write freeze is on, a read is not counted.
    // The founder's answer named the rate limiter; this guard spends from the
    // same counter store for the same purpose, so the same decision covers it
    // (recorded on #6406 as covered in substance; the planner confirms). The
    // counter is a database write. This fails open for GET and HEAD only: every
    // other method is refused by the maintenance gate before a guard runs.
    if (isMaintenanceWritesFrozen() && isReadMethod(req.method)) return true;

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
