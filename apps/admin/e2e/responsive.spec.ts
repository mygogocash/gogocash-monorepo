import { expect, test, type Page } from "@playwright/test";

async function pageOverflowPx(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
}

async function openOverlayNav(page: Page) {
  const toggle = page.getByRole("button", {
    name: "Toggle navigation sidebar",
  });
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(
    page.getByRole("link", { name: /dashboard/i }).first(),
  ).toBeVisible();
}

test.describe("admin phone and tablet layout", () => {
  test("ADM-R01 phone 390: hamburger opens nav and dashboard does not spill sideways", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    await page.waitForLoadState("networkidle");
    await openOverlayNav(page);
    await page
      .getByRole("link", { name: /dashboard/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/dashboard/);
    expect(await pageOverflowPx(page)).toBeLessThanOrEqual(1);
  });

  test("ADM-R02 tablet 768: hamburger opens nav and users list does not spill sideways", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/users");
    await page.waitForLoadState("networkidle");
    await openOverlayNav(page);
    expect(await pageOverflowPx(page)).toBeLessThanOrEqual(1);
  });
});
