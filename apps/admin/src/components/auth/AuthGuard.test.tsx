// @vitest-environment happy-dom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #2263 — the sign-in bounce must keep the deep link whole.
 *
 * `proxy.ts` is the same gate at the edge, but it only runs on the Node/Docker
 * build; the Firebase static export has no edge, so this component is the only
 * thing standing between an emailed `/brands?status=pending_review` and the
 * unfiltered catalogue. Both have to carry the query or the ops-alert CTA
 * degrades on one deploy target and not the other.
 */

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  pathname: "/brands",
  status: "unauthenticated" as "authenticated" | "loading" | "unauthenticated",
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({ status: mocks.status }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => mocks.pathname,
}));

import AuthGuard from "./AuthGuard";

function renderGuard() {
  render(<AuthGuard>protected</AuthGuard>);
}

describe("AuthGuard sign-in redirect", () => {
  beforeEach(() => {
    mocks.replace.mockReset();
    mocks.pathname = "/brands";
    mocks.status = "unauthenticated";
    window.history.replaceState({}, "", "/brands");
  });

  afterEach(() => {
    cleanup();
  });

  // Two params on purpose: with one there is no `&`, so a callback that was
  // never percent-encoded would still parse back correctly and the test would
  // pass against a broken implementation.
  it("given a deep link with a query > then callbackUrl keeps the whole query, encoded", async () => {
    window.history.replaceState(
      {},
      "",
      "/brands?status=pending_review&market=TH",
    );

    renderGuard();

    await waitFor(() => expect(mocks.replace).toHaveBeenCalled());
    const raw = mocks.replace.mock.calls[0][0] as string;
    expect(raw).toBe(
      "/signin?callbackUrl=%2Fbrands%3Fstatus%3Dpending_review%26market%3DTH",
    );

    const target = new URL(raw, "https://admin.test");
    expect(target.pathname).toBe("/signin");
    expect([...target.searchParams.keys()]).toEqual(["callbackUrl"]);
    expect(target.searchParams.get("callbackUrl")).toBe(
      "/brands?status=pending_review&market=TH",
    );
  });

  it("given a bare protected route > then callbackUrl is the plain path", async () => {
    renderGuard();

    await waitFor(() => expect(mocks.replace).toHaveBeenCalled());
    const target = new URL(
      mocks.replace.mock.calls[0][0],
      "https://admin.test",
    );
    expect(target.searchParams.get("callbackUrl")).toBe("/brands");
  });

  it("given an SSR-hydrated authenticated session > then it renders children after mount and never redirects", async () => {
    mocks.status = "authenticated";
    window.history.replaceState({}, "", "/brands?status=pending_review");

    const { getByText, queryByText } = render(<AuthGuard>protected</AuthGuard>);

    await waitFor(() => expect(getByText("protected")).toBeTruthy());
    expect(queryByText("Loading…")).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
