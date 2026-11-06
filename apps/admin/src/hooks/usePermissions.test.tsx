// @vitest-environment happy-dom
/**
 * #5326 (founder decision, 2 Nov 2026): the referral offer card, product
 * access and the credit-score set-up are head office's. The hook reads it
 * from the signed-in admin's scope, and leaves the Fee structure rule
 * (`canMutateGlobal`, head office or a region lead) as it was.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  user: {} as Record<string, unknown> | undefined,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: session.user ? { user: session.user } : null,
    status: session.user ? "authenticated" : "unauthenticated",
  }),
}));

vi.mock("@/hooks/useRoles", () => ({
  useRolesQuery: () => ({ data: undefined, isSuccess: true, isError: false }),
}));

import { usePermissions } from "./usePermissions";

function signIn(user: Record<string, unknown>) {
  session.user = { role: "super_admin", apiRole: "superadmin", ...user };
}

describe("usePermissions: settings that apply to every country (#5326)", () => {
  beforeEach(() => {
    session.user = undefined;
  });

  it("head office > may change them, and the Fee structure rule holds", () => {
    signIn({ scope: { kind: "hq" }, countrySet: "all" });
    const { result } = renderHook(() => usePermissions());

    expect(result.current.canChangeGlobalSetting).toBe(true);
    expect(result.current.canMutateGlobal).toBe(true);
  });

  it("a region lead > may not change them; the Fee structure rule still lets them through", () => {
    signIn({
      scope: { kind: "region", regionIds: ["sea"] },
      countrySet: ["TH", "VN"],
    });
    const { result } = renderHook(() => usePermissions());

    expect(result.current.canChangeGlobalSetting).toBe(false);
    expect(result.current.canMutateGlobal).toBe(true);
  });

  it("a region lead whose session sends no country list > still may not", () => {
    signIn({ scope: { kind: "region", regionIds: ["sea"] }, countrySet: "x" });
    const { result } = renderHook(() => usePermissions());

    expect(result.current.isHq).toBe(true);
    expect(result.current.canChangeGlobalSetting).toBe(false);
  });

  it("a country team > may not change them, nor the Fee structure", () => {
    signIn({
      scope: { kind: "country", countryCodes: ["TH"] },
      countrySet: ["TH"],
    });
    const { result } = renderHook(() => usePermissions());

    expect(result.current.canChangeGlobalSetting).toBe(false);
    expect(result.current.canMutateGlobal).toBe(false);
  });
});

/*
 * #5645: an admin whose regions resolve to no countries holds no market, and
 * the API refuses its worldwide writes with the out-of-scope 403. The page
 * offers no Save there either; head office and a region with countries keep
 * it, and a country team never had it.
 */
describe("usePermissions: worldwide records need a market (#5645)", () => {
  beforeEach(() => {
    session.user = undefined;
  });

  it.each([
    [
      "a region whose regions resolve to no countries",
      { scope: { kind: "region", regionIds: ["retired"] }, countrySet: [] },
    ],
    [
      "an unknown region slug, with no country list in the session",
      { scope: { kind: "region", regionIds: ["gone"] } },
    ],
  ])("%s > may not change a worldwide record", (_who, user) => {
    signIn(user);
    const { result } = renderHook(() => usePermissions());

    expect(result.current.countrySet).toEqual([]);
    expect(result.current.canMutateGlobal).toBe(false);
  });

  it.each([
    ["head office", { scope: { kind: "hq" }, countrySet: "all" }],
    [
      "a region with countries",
      { scope: { kind: "region", regionIds: ["sea"] } },
    ],
  ])("%s > still may", (_who, user) => {
    signIn(user);
    const { result } = renderHook(() => usePermissions());

    expect(result.current.canMutateGlobal).toBe(true);
  });
});
