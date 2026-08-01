import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Both screens pull in AccountPageShell / CustomerDesktopHeader chrome that reaches
// expo-localization (the native `expo` global is absent under happy-dom). Device locale
// is not under test — stub it at the seam, as the sibling render suites do.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "mycashback-user",
    access_token: "mycashback-user-token",
  }),
}));

import { CustomerMoneyActionScreen } from "@mobile/screens/CustomerMoneyActionScreen";
import { CustomerMyCashbackSignInScreen } from "@mobile/screens/CustomerMyCashbackSignInScreen";

// #810 — REGRESSION SUITE.
//
// The API stopped settling MyCashback against a recomputed phone/email match in
// #831: money now moves only against an explicit `User.mycashback_linked_ids`
// link, and an unlinked user's MyCashback balance is zero. The app never caught
// up — it kept telling live customers they had a linked MyCashback account and a
// four-figure MyCashback payout balance, and let them "verify" a link with a
// hardcoded OTP that no request ever left the device for.
//
// The whole render config runs with EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=fixtures, so
// these tests stub the env to a LIVE build — the configuration that actually
// ships (src/config/mobileAppConfig.ts defaults accountDataSource to "backend").

afterEach(() => {
  vi.unstubAllEnvs();
});

function renderLive(
  element: Parameters<typeof render>[0],
): ReturnType<typeof render> {
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, element),
  );
}

function renderFixtures(
  element: Parameters<typeof render>[0],
): ReturnType<typeof render> {
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, element),
  );
}

const myCashbackScreen = createElement(CustomerMoneyActionScreen, {
  mode: "myCashback",
});

describe("/withdraw/my-cashback — fixture money must not render live (#810)", () => {
  it("given a live build > then none of the hardcoded MyCashback amounts appear", () => {
    renderLive(myCashbackScreen);

    // The hero copy proves the MyCashback surface itself rendered, so an absent
    // amount below is the guard working rather than a screen that failed to mount.
    expect(screen.getByText("My Cashback")).toBeTruthy();

    expect(screen.queryByText("3,504.60 THB")).toBeNull();
    expect(screen.queryByText("633.60 THB")).toBeNull();
    expect(screen.queryByText("3,180.24 THB")).toBeNull();
    // The rows' labels go with the amounts — a label with no number would just
    // be a differently-shaped lie.
    expect(screen.queryByText("Available payout balance")).toBeNull();
  });

  it("given the design-fixtures build > then the parity card still renders", () => {
    renderFixtures(myCashbackScreen);
    expect(screen.getByText("3,504.60 THB")).toBeTruthy();
    expect(screen.getByText("633.60 THB")).toBeTruthy();
    expect(screen.getByText("3,180.24 THB")).toBeTruthy();
  });
});

describe("MyCashback link wizard — no mock verification on a live build (#810)", () => {
  const signInScreen = createElement(CustomerMyCashbackSignInScreen);

  it("given a live build with claim dark > then the flow says it is unavailable and Next is disabled", () => {
    renderLive(signInScreen);

    expect(
      screen.getByText("This sign-in method is not available yet."),
    ).toBeTruthy();
    expect(
      screen.getByText("Try another option or check back later."),
    ).toBeTruthy();

    const next = screen.getByRole("button", { name: "Next" });
    expect(next.getAttribute("aria-disabled")).toBe("true");
  });

  it("given a live build with claim client enabled > then the unavailable banner is gone and Next can enable", () => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED", "true");
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      createElement(QueryClientProvider, { client: queryClient }, signInScreen),
    );

    expect(
      screen.queryByText("This sign-in method is not available yet."),
    ).toBeNull();

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByPlaceholderText("Phone Number"), {
      target: { value: "0812345678" },
    });
    const next = screen.getByRole("button", { name: "Next" });
    expect(next.getAttribute("aria-disabled")).not.toBe("true");
  });

  // The core lie: consent + a phone number + the constant "123456" produced a
  // "Verification successful" screen while nothing was sent or persisted.
  it("given a live build > then completing the form can never reach the success screen", () => {
    renderLive(signInScreen);

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByPlaceholderText("Phone Number"), {
      target: { value: "0812345678" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    // Still on the method step: no OTP entry, no "code sent" claim, no success.
    expect(screen.queryByText("Verification Code")).toBeNull();
    expect(screen.queryByText("Code is sent to phone number :")).toBeNull();
    expect(screen.queryByText("Verification successful")).toBeNull();
    expect(
      screen.getByText("Select Your Preferred Linking Method"),
    ).toBeTruthy();
  });

  it("given the design-fixtures build > then the demo flow still advances to the OTP step", () => {
    renderFixtures(signInScreen);

    expect(
      screen.queryByText("This sign-in method is not available yet."),
    ).toBeNull();

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByPlaceholderText("Phone Number"), {
      target: { value: "0812345678" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByText("Verification Code")).toBeTruthy();
  });
});

// The wallet dashboard only mounts on the authenticated fixtures branch, so the
// live label is guarded at the source seam instead: the screen must resolve the
// accessibilityLabel rather than hand the fixture string straight to the view.
// resolveWalletSummaryAccessibilityLabel itself is covered in
// src/__tests__/mycashback-surfaces.test.ts.
describe("wallet cashback summary a11y label is resolved, not hardcoded (#810)", () => {
  const walletSource = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../screens/CustomerWalletScreen.tsx",
    ),
    "utf8",
  );

  it("routes the summary card label through resolveWalletSummaryAccessibilityLabel", () => {
    expect(walletSource).toContain("resolveWalletSummaryAccessibilityLabel(");
    // The bare fixture string (which reads "Total Cashback Available: 3,180.24"
    // aloud) must no longer be the label itself.
    expect(walletSource).not.toContain(
      "accessibilityLabel={webWalletAccessibleSummary}",
    );
  });
});
