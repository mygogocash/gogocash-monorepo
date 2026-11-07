import { describe, expect, it, vi } from "vitest";

import { performAdminSignOut } from "./adminSignOut";

function dependencies(directApi: boolean) {
  return {
    directApi,
    revokeDirectSession: vi.fn(async () => {}),
    revokeBffSession: vi.fn(async () => {}),
    nextAuthSignOut: vi.fn(async () => {}),
    clearMockSession: vi.fn(),
    redirectToSignIn: vi.fn(),
  };
}

describe("performAdminSignOut", () => {
  it("revokes and redirects through the direct API session contract", async () => {
    const deps = dependencies(true);

    await performAdminSignOut(deps);

    expect(deps.revokeDirectSession).toHaveBeenCalledTimes(1);
    expect(deps.nextAuthSignOut).not.toHaveBeenCalled();
    expect(deps.revokeBffSession).not.toHaveBeenCalled();
    expect(deps.clearMockSession).toHaveBeenCalledTimes(1);
    expect(deps.redirectToSignIn).toHaveBeenCalledTimes(1);
  });

  it("preserves local state when direct revocation is uncertain", async () => {
    const deps = dependencies(true);
    deps.revokeDirectSession.mockRejectedValue(new Error("offline"));

    await expect(performAdminSignOut(deps)).rejects.toThrow("offline");

    expect(deps.clearMockSession).not.toHaveBeenCalled();
    expect(deps.redirectToSignIn).not.toHaveBeenCalled();
    expect(deps.nextAuthSignOut).not.toHaveBeenCalled();
  });

  it("revokes the BFF bearer before deleting local and NextAuth state", async () => {
    const deps = dependencies(false);

    await performAdminSignOut(deps);

    expect(deps.revokeBffSession).toHaveBeenCalledTimes(1);
    expect(deps.nextAuthSignOut).toHaveBeenCalledTimes(1);
    expect(deps.revokeDirectSession).not.toHaveBeenCalled();
    expect(deps.revokeBffSession.mock.invocationCallOrder[0]).toBeLessThan(
      deps.clearMockSession.mock.invocationCallOrder[0],
    );
    expect(deps.clearMockSession.mock.invocationCallOrder[0]).toBeLessThan(
      deps.nextAuthSignOut.mock.invocationCallOrder[0],
    );
    expect(deps.redirectToSignIn).not.toHaveBeenCalled();
  });

  describe("given site data blocked, so clearing the mock marker throws", () => {
    const blocked = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };

    it("still redirects after the direct session is revoked", async () => {
      const deps = dependencies(true);
      deps.clearMockSession.mockImplementation(blocked);

      await expect(performAdminSignOut(deps)).resolves.toBeUndefined();

      expect(deps.revokeDirectSession).toHaveBeenCalledTimes(1);
      expect(deps.clearMockSession).toHaveBeenCalledTimes(1);
      expect(deps.redirectToSignIn).toHaveBeenCalledTimes(1);
    });

    it("still clears the NextAuth session after the BFF bearer is revoked", async () => {
      const deps = dependencies(false);
      deps.clearMockSession.mockImplementation(blocked);

      await expect(performAdminSignOut(deps)).resolves.toBeUndefined();

      expect(deps.revokeBffSession).toHaveBeenCalledTimes(1);
      expect(deps.clearMockSession).toHaveBeenCalledTimes(1);
      expect(deps.nextAuthSignOut).toHaveBeenCalledTimes(1);
    });
  });

  it("preserves browser state when BFF revocation is uncertain", async () => {
    const deps = dependencies(false);
    deps.revokeBffSession.mockRejectedValue(new Error("offline"));

    await expect(performAdminSignOut(deps)).rejects.toThrow("offline");

    expect(deps.clearMockSession).not.toHaveBeenCalled();
    expect(deps.nextAuthSignOut).not.toHaveBeenCalled();
    expect(deps.redirectToSignIn).not.toHaveBeenCalled();
  });
});
