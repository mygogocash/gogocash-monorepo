import { createElement } from "react";
import { Text, View } from "react-native";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";

// Route loading uses a premium generic skeleton by default. Screens can still provide a
// content-shaped override (Wallet, Shop Detail, etc.), and account-resource guards forward it.

describe("CustomerRouteState loading skeleton", () => {
  it("renders the provided loadingSkeleton instead of the spinner card on the loading variant", () => {
    render(
      createElement(CustomerRouteState, {
        variant: "loading",
        loadingSkeleton: createElement(
          View,
          { testID: "wallet-skeleton" },
          createElement(Text, {}, "skeleton")
        ),
      })
    );
    expect(screen.getByTestId("wallet-skeleton")).toBeTruthy();
    // In skeleton mode the spinner-card title must NOT render.
    expect(screen.queryByText("Loading GoGoCash")).toBeNull();
  });

  it("renders an accessible generic skeleton when no loadingSkeleton is provided", () => {
    render(createElement(CustomerRouteState, { variant: "loading" }));
    expect(screen.getByTestId("route-loading-skeleton")).toBeTruthy();
    expect(
      screen.getByRole("progressbar", { name: /Loading GoGoCash/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Loading GoGoCash")).toBeNull();
  });

  it("uses the compact generic skeleton for embedded route loading", () => {
    render(createElement(CustomerRouteState, { embedded: true, variant: "loading" }));
    expect(screen.getByTestId("route-loading-skeleton-embedded")).toBeTruthy();
  });

  it("keeps visible status copy for active authentication handoffs", () => {
    render(
      createElement(CustomerRouteState, {
        body: "Completing your secure sign-in.",
        loadingPresentation: "status",
        title: "Signing you in",
        variant: "loading",
      })
    );

    expect(screen.getByText("Signing you in")).toBeTruthy();
    expect(screen.getByText("Completing your secure sign-in.")).toBeTruthy();
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(
      screen.getByRole("progressbar", {
        name: /Signing you in.*Completing your secure sign-in/,
      }),
    ).toBeTruthy();
    expect(screen.queryByTestId("route-loading-skeleton")).toBeNull();
  });
});

describe("CustomerAccountResourceState forwards the loading skeleton", () => {
  it("renders loadingSkeleton when the resource is loading", () => {
    render(
      createElement(CustomerAccountResourceState, {
        loadingSkeleton: createElement(View, { testID: "acct-skeleton" }),
        resource: { status: "loading" } as never,
        resourceLabel: "wallet",
      })
    );
    expect(screen.getByTestId("acct-skeleton")).toBeTruthy();
  });

  it("uses the generic skeleton when no content-specific skeleton is passed", () => {
    render(
      createElement(CustomerAccountResourceState, {
        resource: { status: "loading" } as never,
        resourceLabel: "wallet",
      })
    );
    expect(screen.getByTestId("route-loading-skeleton")).toBeTruthy();
  });
});
