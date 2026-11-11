import { expect } from "@playwright/test";
import { loadCustomerSeed, seedJwtSession, test } from "./helpers";

test.describe("customer auth guard", () => {
  test("CUS-13 protected wallet redirects when logged out", async ({ page }) => {
    await page.goto("/wallet");
    await expect(page).toHaveURL(/login/, { timeout: 20_000 });
  });
});

test.describe("public auth legal consent", () => {
  test("GGC-232 accepts Privacy Notice and Terms of Service with one checkbox", async ({
    isMobile,
    page,
  }) => {
    const response = await page.goto("/login", {
      waitUntil: "domcontentloaded",
    });
    expect(response?.ok()).toBeTruthy();

    const form = page.locator('[aria-label="Sign in form"]');
    const legalConsent = form.getByRole("checkbox", {
      name: "I have read and understand Privacy Notice and Terms of Service",
    });
    const privacyNotice = form.getByRole("link", { name: "Privacy Notice" });
    const termsOfService = form.getByRole("link", { name: "Terms of Service" });

    // Two layouts, one rule. The form draws both ticks itself (desktop, and
    // the legacy design on a phone). The new design on a phone asks for them
    // in the "Before you sign in" sheet, which opens when Sign in is pressed.
    // A preview spec never presses it (it sends the code), so the sheet itself
    // is covered on the local stack by auth-consent-sheet.spec.ts; here the
    // phone page must still lead to it.
    const sheetNote = page.getByText(
      "Next, we'll ask you to tick 2 terms to accept",
    );
    await expect(legalConsent.or(sheetNote)).toBeVisible();
    if (await sheetNote.isVisible()) {
      expect(isMobile, "desktop must draw the ticks on the form").toBe(true);
      const submit = page.getByRole("button", { name: "Sign in", exact: true });
      await expect(page.getByRole("checkbox")).toHaveCount(0);
      await expect(submit).toBeDisabled();
      await page
        .getByRole("textbox", { name: "Phone number" })
        .fill("0812345678");
      await expect(submit).toBeEnabled();
      return;
    }

    await expect(legalConsent).toBeVisible();
    await expect(legalConsent).not.toBeChecked();
    await expect(privacyNotice).toHaveAttribute("href", "/privacy-notice");
    await expect(termsOfService).toHaveAttribute("href", "/terms-of-service");

    await form.getByRole("textbox", { name: "Phone Number" }).fill("0812345678");
    await form
      .getByRole("checkbox", {
        name: /I confirm I am at least 20 years of age/,
      })
      .click();

    const signIn = form.getByRole("button", { name: "Sign in", exact: true });
    await expect(signIn).toBeDisabled();

    for (const legalLink of [privacyNotice, termsOfService]) {
      await legalLink.evaluate((element) => {
        element.addEventListener("click", (event) => event.preventDefault(), {
          once: true,
        });
      });
      await legalLink.click();
      await expect(legalConsent).not.toBeChecked();
      await expect(signIn).toBeDisabled();
    }

    await legalConsent.click();
    await expect(legalConsent).toBeChecked();
    await expect(signIn).toBeEnabled();
  });
});

test.describe("customer JWT routes", () => {
  test.beforeEach(async ({ page }) => {
    const seed = loadCustomerSeed();
    test.skip(!seed, "E2E seed missing — run npm run e2e:seed");
    await seedJwtSession(page, seed!);
  });

  test("CUS-06 wallet loads with backend JWT", async ({ page }) => {
    await page.goto("/wallet");
    await expect(page.getByText(/wallet|cashback|withdraw/i).first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test("CUS-07 payout methods loads", async ({ page }) => {
    await page.goto("/method");
    await expect(page.getByText(/Withdraw Method|withdrawal methods/i).first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test("CUS-05 favorites loads", async ({ page }) => {
    await page.goto("/favorite");
    await expect(page.getByText(/favorite|saved/i).first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test("CUS-09 quest hub loads", async ({ page }) => {
    await page.goto("/quest");
    await expect(page.getByText(/quest|reward|point/i).first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test("CUS-11 referral loads", async ({ page }) => {
    await page.goto("/referral");
    await expect(page.getByText(/refer|invite|share/i).first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test("CUS-12 profile loads", async ({ page }) => {
    await page.goto("/profile");
    await expect(page.getByText(/Profile|Personal Information/i).first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test("CUS-10 missing orders form loads", async ({ page }) => {
    await page.goto("/missing-orders");
    await expect(page.getByText(/missing order|claim|submit/i).first()).toBeVisible({
      timeout: 30_000,
    });
  });

  test("withdraw page loads", async ({ page }) => {
    await page.goto("/withdraw");
    await expect(page.getByText(/withdraw/i).first()).toBeVisible({ timeout: 30_000 });
  });

  test("privacy center loads with backend JWT", async ({ page }) => {
    await page.goto("/privacy-center");
    await expect(page.getByText(/Privacy center|consent/i).first()).toBeVisible({
      timeout: 30_000,
    });
  });
});
