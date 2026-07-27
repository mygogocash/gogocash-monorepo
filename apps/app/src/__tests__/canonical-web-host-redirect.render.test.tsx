import { createElement } from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let mockPathname = "/";
const redirectWebAliasToCanonicalHost = vi.fn(() => false);

vi.mock("expo-router", () => ({
  usePathname: () => mockPathname,
}));

vi.mock("@mobile/auth/canonicalWebOrigin", () => ({
  redirectWebAliasToCanonicalHost: () => redirectWebAliasToCanonicalHost(),
}));

describe("CanonicalWebHostRedirect (render / web)", () => {
  beforeEach(() => {
    mockPathname = "/";
    redirectWebAliasToCanonicalHost.mockClear();
  });

  it("given SPA navigates to /login > then re-runs the alias→canonical host redirect", async () => {
    const { CanonicalWebHostRedirect } = await import(
      "@mobile/auth/CanonicalWebHostRedirect"
    );

    const { rerender } = render(createElement(CanonicalWebHostRedirect));
    expect(redirectWebAliasToCanonicalHost).toHaveBeenCalledTimes(1);

    mockPathname = "/login";
    rerender(createElement(CanonicalWebHostRedirect));
    expect(redirectWebAliasToCanonicalHost).toHaveBeenCalledTimes(2);
  });
});
