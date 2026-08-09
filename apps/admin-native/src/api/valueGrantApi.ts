/**
 * Granting value to a user: points and conversion rewards.
 *
 * These are the two admin surfaces that MINT balance rather than move or
 * display it. They do not share an endpoint or a payload, but they share the
 * only thing that matters here — "credit N to user X, right now, with no undo".
 *
 * Modelled as one kind-parameterised call so the confirmation wording has a
 * single implementation. On this band the confirmation IS the control, and two
 * copies of it are two chances for one to say less than the other.
 */
import type { AdminApiClient } from "./client";

export type ValueGrantKind = "points" | "reward";

export type ValueGrant = {
  kind: ValueGrantKind;
  /** point_name / reward_type — a label, not an identifier. */
  label: string;
  amount: number;
  /** Recipient as the operator typed it. The API resolves it. */
  user: string;
  /** Rewards only. Points have no currency. */
  currency?: string;
};

export class InvalidGrantError extends Error {}

/**
 * Rejected before any request. A grant is not the place to discover that the
 * server also validates: a NaN that reaches the API as `null` may be stored as
 * zero, and a negative amount is a clawback nobody authorised.
 */
export function assertGrantable(grant: ValueGrant): void {
  // Checked in the order the form is filled, top-down. Reporting the last empty
  // field first reads as "the thing I just typed is wrong".
  if (!grant.user.trim())
    throw new InvalidGrantError("A recipient is required.");
  if (!Number.isFinite(grant.amount)) {
    throw new InvalidGrantError("Amount must be a number.");
  }
  if (grant.amount <= 0) {
    // Deliberately not "must be positive": zero is a no-op that still writes an
    // audit row, and negative is a clawback this screen does not authorise.
    throw new InvalidGrantError("Amount must be greater than zero.");
  }
  if (grant.kind === "reward" && !grant.currency?.trim()) {
    throw new InvalidGrantError("A currency is required for rewards.");
  }
  if (!grant.label.trim()) throw new InvalidGrantError("A label is required.");
}

export async function grantValue(
  client: AdminApiClient,
  grant: ValueGrant,
): Promise<void> {
  assertGrantable(grant);

  if (grant.kind === "points") {
    // Note the namespace: /point/admin-create-point, NOT /admin/points.
    await client.request("/point/admin-create-point", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        point_name: grant.label.trim(),
        point_amount: grant.amount,
        user: grant.user.trim(),
      }),
    });
    return;
  }

  // Rewards live under /withdraw, not /reward — the route name predicts nothing.
  await client.request("/withdraw/create-conversion-reward", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      reward_type: grant.label.trim(),
      reward_amount: grant.amount,
      reward_currency: grant.currency?.trim(),
      user: grant.user.trim(),
    }),
  });
}

/**
 * The confirmation line. Exported and tested because it is the safeguard: an
 * operator checks this string, not the form they just filled in.
 */
export function describeGrant(grant: ValueGrant): string {
  const amount =
    grant.kind === "points"
      ? `${grant.amount} points`
      : `${grant.amount} ${grant.currency?.trim() ?? ""}`.trim();
  return `Credit ${amount} to ${grant.user.trim()} as "${grant.label.trim()}"`;
}
