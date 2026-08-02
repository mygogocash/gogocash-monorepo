import { createElement } from "react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  CustomerCheckoutResultScreen,
  toHttpCheckoutUrl,
} from "@mobile/screens/CustomerCatalogScreens";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

const catalogSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerCatalogScreens.tsx"),
  "utf8",
);

vi.mock("expo-router", () => ({
  router: {
    push: vi.fn(),
    replace: vi.fn(),
  },
  useLocalSearchParams: () => ({}),
}));

describe("CustomerCatalogScreens", () => {
  it("renders checkout success state without admin controls", () => {
    render(
      createElement(
        ThemeProvider,
        {},
        createElement(CustomerCheckoutResultScreen, { status: "success" }),
      ),
    );

    expect(screen.getByText("Payment received. Your order will update shortly.")).toBeTruthy();
    expect(screen.queryByText("Publish")).toBeNull();
    expect(screen.queryByText("Archive")).toBeNull();
  });

  it("catalog empty states > given dark mode tokens > then StateText uses readable muted ink", () => {
    expect(catalogSource).toMatch(
      /function StateText[\s\S]*?color: colors\.muted/,
    );
    expect(catalogSource).not.toMatch(
      /function StateText[\s\S]*?color: colors\.textSoft/,
    );
  });

  // prod-readiness F19: the checkout URL is server-provided and must be opened
  // only after an HTTPS/credential check, never raw.
  it("checkout > only opens a validated HTTPS checkout URL", () => {
    expect(
      toHttpCheckoutUrl("https://checkout.stripe.com/c/pay/cs_test_123"),
    ).toBe("https://checkout.stripe.com/c/pay/cs_test_123");
    expect(toHttpCheckoutUrl("http://checkout.stripe.com/c/pay/cs_test_123")).toBeNull();
    expect(toHttpCheckoutUrl("https://user:secret@checkout.stripe.com/pay")).toBeNull();
    expect(toHttpCheckoutUrl("javascript:alert(1)")).toBeNull();
    expect(toHttpCheckoutUrl("ftp://example.com/file")).toBeNull();
    expect(toHttpCheckoutUrl("not a url")).toBeNull();
    expect(toHttpCheckoutUrl("")).toBeNull();
    expect(toHttpCheckoutUrl(undefined)).toBeNull();
  });

  it("checkout > routes the server URL through the validator, not openURL directly", () => {
    expect(catalogSource).toContain("toHttpCheckoutUrl(session.checkout_url)");
    expect(catalogSource).not.toMatch(
      /Linking\.openURL\(session\.checkout_url\)/,
    );
  });
});
