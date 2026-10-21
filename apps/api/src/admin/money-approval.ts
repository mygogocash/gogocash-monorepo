import { ForbiddenException, SetMetadata } from '@nestjs/common';

/**
 * Accountant-only approval of withdrawals and money grants (#3113 slice C).
 *
 * Founder decision Q1 (2026-10-03): only holders of `withdraw:approve` — the
 * built-in Accountant role — approve withdrawals and money grants. The owner
 * (superadmin) and the Admin tier lose that right; a superadmin self-assigning
 * the Accountant role (audited as `admin_role.changed`) is the emergency path.
 *
 * WHY A FLAG
 * Revoking approval from every current approver the moment this deploys would
 * stop payouts before anyone holds the new role. So enforcement sits behind
 * `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY`, and ops assign the role first:
 *
 * - literal `1`: strict. Only `withdraw:approve` holders pass a money-approval
 *   route; superadmin and Admin without it get 403.
 * - unset or anything else (`true`, `0`, ` 1`): today's rank-based gates,
 *   unchanged. The Accountant can also act, so the role can be proven before
 *   the flip.
 *
 * Read per request, like `readMaintenanceMode`, so tests and a redeploy both
 * see the current value. Rollback is unsetting the variable.
 */
export const ACCOUNTANT_ONLY_APPROVAL_ENV = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';

/** The permission that IS the right to approve money. */
export const MONEY_APPROVAL_PERMISSION = 'withdraw:approve';

/** Built-in role id; identical in the API and admin-UI vocabularies. */
export const ACCOUNTANT_ROLE_ID = 'accountant';

type Env = Readonly<Record<string, string | undefined>>;

export function isAccountantOnlyApproval(env: Env = process.env): boolean {
  return env[ACCOUNTANT_ONLY_APPROVAL_ENV] === '1';
}

export const MONEY_APPROVAL_KEY = 'admin-money-approval:scope';

/**
 * - `route`: every call to the route approves money (approve, mark-paid,
 *   reward and point grants, wallet adjust). RolesGuard enforces it.
 * - `handler`: only some bodies approve money (update-request-withdraw to
 *   approved/paid/returned, cashback-request approve). Multipart bodies are parsed
 *   AFTER guards run, so RolesGuard cannot see the status; the handler calls
 *   `assertMoneyApprover` once the body is known, before any write.
 */
export type MoneyApprovalScope = 'route' | 'handler';

export const MoneyApproval = (scope: MoneyApprovalScope = 'route') =>
  SetMetadata(MONEY_APPROVAL_KEY, scope);

/** Names the role an operator must ask for; never echoes the caller's role. */
export const MONEY_APPROVAL_FORBIDDEN_MESSAGE =
  'Only admins with the Accountant role can approve withdrawals and money grants. Ask a Super Admin to assign the Accountant role if you need access.';

/**
 * Symbol key, so neither a body, a header nor a query string can set it. Only
 * RolesGuard writes it, after resolving the caller's permissions from the
 * database-authoritative role.
 */
const MONEY_APPROVER = Symbol('admin-money-approver');

export function markMoneyApprover(request: object, holds: boolean): void {
  (request as Record<symbol, boolean>)[MONEY_APPROVER] = holds;
}

/**
 * Handler-side half of a `@MoneyApproval('handler')` route. No-op unless the
 * flag is on. Fails CLOSED: a request RolesGuard never vouched for is refused.
 */
export function assertMoneyApprover(
  request: unknown,
  env: Env = process.env,
): void {
  if (!isAccountantOnlyApproval(env)) return;
  const holds =
    typeof request === 'object' &&
    request !== null &&
    (request as Record<symbol, unknown>)[MONEY_APPROVER] === true;
  if (!holds) {
    throw new ForbiddenException(MONEY_APPROVAL_FORBIDDEN_MESSAGE);
  }
}
