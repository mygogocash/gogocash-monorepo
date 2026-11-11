import { expect } from "@playwright/test";
import { test } from "./helpers";

// GGC-232 on the phone layout (#5990). Local stack only: this spec presses
// Sign in, which opens the "Before you sign in" sheet and holds the sign-in.
// "Accept and sign in" is what sends the code, and this spec never presses it.
// Like the other hermetic specs it refuses a non-loopback origin and aborts
// every request that is not the app's own, so even a regression in the hold
// cannot send anything. It is not in PREVIEW_SAFE_SPECS and must not be.

function requireLoopbackOrigin(baseURL: string | undefined): string {
  if (!baseURL) {
    throw new Error("The consent sheet spec requires an explicit app baseURL.");
  }
  const url = new URL(baseURL);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error(
      `The consent sheet spec refuses a non-loopback origin: ${url.origin}`,
    );
  }
  return url.origin;
}

const LEGAL_CONSENT =
  "I have read and understand Privacy Notice and Terms of Service";

test.describe("phone sign-in consent sheet", () => {
  test("GGC-232 the sheet takes privacy and terms as one tick and holds the sign-in", async ({
    baseURL,
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "backend-mobile",
      "The sheet is the phone layout; auth-routes.spec.ts covers the desktop form",
    );
    const appOrigin = requireLoopbackOrigin(baseURL);
    const apiOrigin = process.env.E2E_API_URL ?? "http://localhost:8080";
    const attempts: string[] = [];
    page.on("request", (request) =>
      attempts.push(`${request.method()} ${request.url()}`),
    );
    await page.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin === appOrigin) {
        await route.continue();
        return;
      }
      await route.abort("blockedbyclient");
    });

    await page.goto("/login", { waitUntil: "domcontentloaded" });
    const phone = page.getByRole("textbox", { name: "Phone number" });
    await expect(phone).toBeVisible();
    test.skip(
      await page.getByRole("checkbox", { name: LEGAL_CONSENT }).isVisible(),
      "EXPO_PUBLIC_DESIGN_MIX=none draws the legacy form with inline ticks, not the sheet",
    );

    await phone.fill("0812345678");
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    await expect(submit).toBeEnabled();
    const beforePress = attempts.length;
    await submit.click();

    const sheet = page.getByTestId("guide-signin-agree-sheet");
    await expect(
      sheet.getByRole("heading", { name: "Before you sign in" }),
    ).toBeVisible();
    // Opening the sheet only holds the sign-in: nothing is written and nothing
    // goes to the API.
    const sent = attempts.slice(beforePress);
    expect(sent.filter((line) => !line.startsWith("GET "))).toEqual([]);
    expect(sent.filter((line) => line.includes(apiOrigin))).toEqual([]);

    const legalConsent = sheet.getByRole("checkbox", { name: LEGAL_CONSENT });
    const ageConsent = sheet.getByRole("checkbox", {
      name: /I confirm I am at least 20 years of age/,
    });
    const acceptAll = sheet.getByRole("checkbox", { name: "Accept all" });
    const accept = sheet.getByRole("button", { name: "Accept and sign in" });

    await expect(
      sheet.getByRole("link", { name: "Privacy Notice" }),
    ).toHaveAttribute("href", "/privacy-notice");
    await expect(
      sheet.getByRole("link", { name: "Terms of Service" }),
    ).toHaveAttribute("href", "/terms-of-service");
    await expect(legalConsent).not.toBeChecked();
    await expect(ageConsent).not.toBeChecked();
    await expect(accept).toBeDisabled();

    await ageConsent.click();
    await expect(ageConsent).toBeChecked();
    await expect(legalConsent).not.toBeChecked();
    await expect(accept).toBeDisabled();

    await legalConsent.click();
    await expect(legalConsent).toBeChecked();
    await expect(acceptAll).toBeChecked();
    await expect(accept).toBeEnabled();

    // With both ticked, Accept all clears both; pressed again it ticks both.
    await acceptAll.click();
    await expect(legalConsent).not.toBeChecked();
    await expect(ageConsent).not.toBeChecked();
    await expect(accept).toBeDisabled();
    await acceptAll.click();
    await expect(accept).toBeEnabled();

    // Close drops the held sign-in. "Accept and sign in" is never pressed.
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toBeHidden();
  });
});
