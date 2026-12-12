import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MobileSession } from "@mobile/auth/session";
import { useProfileInfoPassword } from "@mobile/screens/guide/profileInfo/useProfileInfoPassword";

/*
 * #3664 change password on Personal Information: the row shows when this
 * device's Firebase password user is this account's login. The backend token
 * names two logins: `firebaseId` (the main login) and `passwordLoginId` (the
 * current password login, which an email change moves). Either one counts.
 */

const env = vi.hoisted(() => ({
  accountDataSource: "backend",
  apiUrl: "https://api.example",
}));
const owner = vi.hoisted(() => vi.fn());

vi.mock("@mobile/config/env", () => ({ getMobileEnv: () => env }));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => null,
    updateSessionIfAccessTokenMatches: async () => true,
  }),
}));
vi.mock("@mobile/auth/emailPasswordAuth", () => ({
  getEmailPasswordCredentialOwner: () => owner(),
}));
vi.mock("@mobile/hooks/useToast", () => ({
  useToast: () => ({ show: vi.fn() }),
}));
vi.mock("@mobile/i18n/useCopy", () => ({
  useCopy: () => (text: string) => text,
}));

const jwt = (claims: Record<string, unknown>) =>
  `header.${globalThis.btoa(JSON.stringify(claims))}.signature`;

function sessionWith(claims: Record<string, unknown>): MobileSession {
  return {
    _id: "member-1",
    access_token: jwt(claims),
    email: "New@Example.com",
  };
}

beforeEach(() => {
  env.accountDataSource = "backend";
  owner.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("useProfileInfoPassword (#3664)", () => {
  it("given the token's passwordLoginId is this device's Firebase password user > then the change-password row shows", async () => {
    owner.mockResolvedValue({ uid: "pw-new", email: "new@example.com" });
    const session = sessionWith({ firebaseId: "pw-old", passwordLoginId: "pw-new" });

    const { result } = renderHook(() => useProfileInfoPassword(session));

    await waitFor(() => expect(result.current).not.toBeNull());
  });

  it("given the token names only the old firebaseId > then the row stays hidden", async () => {
    owner.mockResolvedValue({ uid: "pw-new", email: "new@example.com" });
    const session = sessionWith({ firebaseId: "pw-old" });

    const { result } = renderHook(() => useProfileInfoPassword(session));

    await waitFor(() => expect(owner).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current).toBeNull();
  });

  it("given the Firebase user's email is another address > then the row stays hidden, even on a matching uid", async () => {
    owner.mockResolvedValue({ uid: "pw-new", email: "other@example.com" });
    const session = sessionWith({ firebaseId: "pw-new", passwordLoginId: "pw-new" });

    const { result } = renderHook(() => useProfileInfoPassword(session));

    await waitFor(() => expect(owner).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current).toBeNull();
  });
});

/*
 * D3 (the founder, 12 Dec 2026): a screen keeps this hook above its desktop-line
 * switch, so the page swap no longer remounts it. The remount used to look for
 * the owner again, and the first look can find nobody while Firebase is still
 * restoring its user. `askAgainOn` keeps that second look, and only after a miss.
 */
describe("useProfileInfoPassword · askAgainOn (D3)", () => {
  it("given the first look found nobody > a new askAgainOn looks again, and the row shows once Firebase has its user", async () => {
    owner.mockResolvedValueOnce(null).mockResolvedValue({ uid: "pw-new", email: "new@example.com" });
    const session = sessionWith({ firebaseId: "pw-new" });

    const { rerender, result } = renderHook(({ page }) => useProfileInfoPassword(session, page), { initialProps: { page: "today" } });
    await waitFor(() => expect(owner).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(result.current).toBeNull();

    rerender({ page: "drawn" });

    await waitFor(() => expect(result.current).not.toBeNull());
    expect(owner).toHaveBeenCalledTimes(2);
  });

  it("given a found owner > a new askAgainOn does not look again, so the row and an open pop-up on it stay", async () => {
    owner.mockResolvedValue({ uid: "pw-new", email: "new@example.com" });
    const session = sessionWith({ firebaseId: "pw-new" });

    const { rerender, result } = renderHook(({ page }) => useProfileInfoPassword(session, page), { initialProps: { page: "today" } });
    await waitFor(() => expect(result.current).not.toBeNull());

    rerender({ page: "drawn" });
    await act(async () => {});

    expect(owner).toHaveBeenCalledTimes(1);
    expect(result.current).not.toBeNull();
  });
});
