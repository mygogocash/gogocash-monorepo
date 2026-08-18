import { describe, expect, it } from "vitest";

import {
  ROLE_MUTATION_DISABLED_NOTE,
  isRoleMutationEnabled,
} from "@/lib/rbac/roleMutationAvailability";

/**
 * Role mutation must stay off until the API has endpoints for it.
 *
 * The admin mock implements `POST|PATCH|PUT|DELETE /admin/roles`; the real API
 * implements only `GET`. That asymmetry is why the buttons looked functional in
 * local review — so a test asserting "enabled" would pass locally and still be
 * wrong in production. The assertion is therefore pinned to DISABLED, and
 * flipping the switch is expected to fail here first.
 */
describe("isRoleMutationEnabled", () => {
  it("is disabled, because apps/api exposes no role-mutation endpoint", () => {
    expect(isRoleMutationEnabled()).toBe(false);
  });

  /**
   * Deliberately NOT read from the environment: `config/featureFlags.ts` fails
   * OPEN (only the literal "0" hides a surface), which would expose these
   * controls whenever the variable was simply unset. A source-owned constant
   * cannot be flipped by deployment configuration at all.
   */
  it("ignores deployment configuration entirely", () => {
    const previous = { ...process.env };
    try {
      process.env.NEXT_PUBLIC_ENABLE_ROLE_MUTATION = "1";
      process.env.ADMIN_ROLE_MUTATION_ENABLED = "true";
      expect(isRoleMutationEnabled()).toBe(false);
    } finally {
      process.env = previous;
    }
  });

  it("explains the absence rather than leaving a blank space", () => {
    expect(ROLE_MUTATION_DISABLED_NOTE).toMatch(/read-only/i);
    expect(ROLE_MUTATION_DISABLED_NOTE).toMatch(/not supported by the API/i);
  });
});
