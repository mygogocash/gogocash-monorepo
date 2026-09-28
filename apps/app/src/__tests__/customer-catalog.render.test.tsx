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

/**
 * Comments stripped, for assertions about what the module DOES. The #1517
 * comments explain the `Linking.openURL` defect by name, and a bare source grep
 * cannot tell an explanation of a defect from the defect.
 */
const catalogCode = catalogSource
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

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

  /**
   * #1517 — this file's existing checkout assertion is a source grep, which is
   * exactly why it stayed green while `Linking.openURL(target)` sat on the next
   * line: it only forbade the literal `Linking.openURL(session.checkout_url)`.
   * Forbid the API in this module outright instead of one spelling of it.
   *
   * Why it matters here specifically: react-native-web's `Linking.open()` calls
   * `window.open(...)` and discards the result, and a blocked `window.open`
   * returns null rather than throwing — so `openURL` resolves and the catch
   * never fires. On the money path that is a member who paid nothing, saw no
   * error, and left no exception telemetry.
   */
  it("checkout > no Linking.openURL survives anywhere in this module (#1517)", () => {
    expect(catalogCode).not.toMatch(/Linking\.openURL\(/);
    expect(catalogCode).not.toMatch(/\bLinking\b\s*,/);
    expect(catalogCode).toContain("openTrackedDestination(");
  });

  it("checkout > a failed open tells the member and records it (#1517)", () => {
    const checkout = catalogSource.slice(
      catalogSource.indexOf("async function checkout()"),
      catalogSource.indexOf("} finally {", catalogSource.indexOf("async function checkout()")),
    );
    expect(checkout).toContain("if (!outcome.ok)");
    // Both halves: the member sees it AND it is observable.
    expect(checkout).toContain("toastErrorMessages.checkoutOpenFailed");
    expect(checkout).toContain("captureHandledException");
    // The reason has to reach exception telemetry, or every failure looks
    // identical.
    expect(checkout).toMatch(/Commerce checkout open failed: \$\{outcome\.reason\}/);
  });

  it("checkout > keeps the created session for the retry (#1517)", () => {
    // A checkout session is created server-side BEFORE the open, so minting a
    // new one per attempt strands the previous one with no payment against it.
    expect(catalogSource).toContain("pendingCheckoutTargetRef");
    const checkout = catalogSource.slice(
      catalogSource.indexOf("async function checkout()"),
      catalogSource.indexOf("} finally {", catalogSource.indexOf("async function checkout()")),
    );
    expect(checkout).toContain("let target = pendingCheckoutTargetRef.current");
    // Cleared only once the open actually succeeded.
    expect(checkout).toMatch(/outcome\.ok[\s\S]*pendingCheckoutTargetRef\.current = null/);
  });

  it("banner > a url action no longer opens through a blockable popup (#1517)", () => {
    const banner = catalogCode.slice(catalogCode.indexOf("function followBanner("));
    expect(banner).not.toMatch(/Linking\.openURL/);
    expect(banner).toContain("openTrackedDestination(value)");
    expect(banner).toContain("commerce.banner.open");
  });
});
