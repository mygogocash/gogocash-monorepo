/**
 * Kill switch for creating, editing and deleting admin roles.
 *
 * WHY THIS EXISTS
 * The Role Management page called `createRole` / `updateRole` / `deleteRole`,
 * and the ADMIN MOCK implements all three (`POST|PATCH|PUT|DELETE
 * /admin/roles`). The real API implements only `GET /admin/roles` — there is no
 * role-mutation endpoint anywhere in `apps/api` — so every one of those buttons
 * worked in local review and had nothing to call in production. An operator
 * clicking Save would get a failure, and the page had already told them the
 * action was available.
 *
 * WHY IT IS NOT A `featureFlags.ts` FLAG
 * That module is deliberately fail-OPEN: each surface ships enabled and only the
 * literal "0" hides it, so an unset env can never regress a build. That is right
 * for gating a surface that WORKS but is pre-launch. It is wrong here: the
 * backing endpoints do not exist, so an unset env must not expose the controls.
 * This gate fails CLOSED, and being source-owned it cannot be flipped by
 * deployment configuration at all — the same shape as
 * `mycashback-linking-availability.ts` in the API.
 *
 * TO ENABLE: build `POST`/`PATCH`/`DELETE /admin/roles` in `apps/api`, then flip
 * this to `true`. Reading roles is unaffected and stays available.
 */
const ADMIN_ROLE_MUTATION_ENABLED = false;

/** Whether the UI may offer create / edit / delete for admin roles. */
export function isRoleMutationEnabled(): boolean {
  return ADMIN_ROLE_MUTATION_ENABLED;
}

/**
 * Shown in place of the controls so the page states why they are absent, rather
 * than looking like a rendering bug or a permissions problem.
 */
export const ROLE_MUTATION_DISABLED_NOTE =
  "Role permissions are read-only here. Creating, editing and deleting roles is not supported by the API yet.";
