import { describe, expect, it } from "vitest";

import {
  ROLE_MUTATION_DISABLED_NOTE,
  isRoleMutationEnabled,
} from "@/lib/rbac/roleMutationAvailability";

/**
 * #4262: role mutation is on once `POST|PUT|DELETE /admin/roles` exist.
 * The note string stays for any residual UI that still reads it when off.
 */
describe("isRoleMutationEnabled", () => {
  it("is enabled, because apps/api exposes role-mutation endpoints (#4262)", () => {
    expect(isRoleMutationEnabled()).toBe(true);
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
      process.env.NEXT_PUBLIC_ENABLE_ROLE_MUTATION = "0";
      process.env.ADMIN_ROLE_MUTATION_ENABLED = "false";
      expect(isRoleMutationEnabled()).toBe(true);
    } finally {
      process.env = previous;
    }
  });

  it("keeps the disabled-note copy for any residual off-state UI", () => {
    expect(ROLE_MUTATION_DISABLED_NOTE).toMatch(/read-only/i);
    expect(ROLE_MUTATION_DISABLED_NOTE).toMatch(/not supported by the API/i);
  });
});
