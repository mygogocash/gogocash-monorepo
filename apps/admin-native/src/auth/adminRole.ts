/**
 * Role ranks, mirroring apps/api user-admin.schema.ts.
 *
 * Reimplemented rather than imported: the schema lives in a Nest app that this
 * bundle must not pull in. The RANKS AND THE UI-VOCAB MAP MUST STAY IN STEP with
 * that file — a test names it so the coupling is discoverable from here.
 *
 * The server is authoritative. This exists so the UI stops OFFERING actions the
 * server will refuse: a viewer was shown an Approve button on a payout screen,
 * tapped it, and got a 403. That reads as the app being broken, and it trains
 * an operator to treat refusals as noise.
 */

export type AdminRole = "viewer" | "support" | "approver" | "superadmin";

const ROLE_RANK: Record<AdminRole, number> = {
  viewer: 0,
  support: 1,
  approver: 2,
  superadmin: 3,
};

/**
 * Invited admins carry UI-vocabulary roles; legacy accounts carry API ones.
 * Both reach this app through the same identity field.
 */
const UI_ROLE_TO_API: Record<string, AdminRole> = {
  super_admin: "superadmin",
  admin: "approver",
  editor: "support",
  viewer: "viewer",
};

export function normalizeRole(
  role: string | undefined | null,
): AdminRole | null {
  if (!role) return null;
  const mapped = UI_ROLE_TO_API[role] ?? role;
  return mapped in ROLE_RANK ? (mapped as AdminRole) : null;
}

/**
 * Fail closed on an unrecognised role.
 *
 * A role this app does not know is not a role it may grant approval to. New
 * roles get added server-side, and defaulting them open is how a future
 * read-only tier silently gains a payout button.
 */
export function roleAtLeast(
  role: string | undefined | null,
  required: AdminRole,
): boolean {
  const normalized = normalizeRole(role);
  if (!normalized) return false;
  return ROLE_RANK[normalized] >= ROLE_RANK[required];
}

/** Approving offers, cashback, and changing fees are all `approver` or above. */
export function canApprove(role: string | undefined | null): boolean {
  return roleAtLeast(role, "approver");
}

/**
 * Quest writes and brand-integration attachment are `superadmin` ONLY on the
 * server — stricter than everything canApprove covers.
 *
 * Gating those screens on canApprove would show an `approver` controls that
 * 403, which is the exact "refusal you were invited into" this app already
 * fixed once for viewers.
 */
export function canAdminister(role: string | undefined | null): boolean {
  return roleAtLeast(role, "superadmin");
}
