import { expect, test, type Page } from "@playwright/test";
import { skipAdminUiIfHostedStorageMissing } from "../../../e2e/helpers/admin-storage-skip";

skipAdminUiIfHostedStorageMissing();

async function pageOverflowPx(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
}

async function openOverlayNavFromMore(page: Page) {
  const more = page.getByRole("button", { name: "More" });
  await expect(more).toBeVisible();
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("link", { name: /dashboard/i }).first(),
  ).toBeVisible();
}

test.describe("admin phone and tablet layout", () => {
  test("ADM-R01 phone 390: More opens right nav and dashboard does not spill sideways", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("button", { name: "Toggle navigation sidebar" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Open account menu" }),
    ).toBeVisible();
    await openOverlayNavFromMore(page);
    const menuAside = page.locator("aside[data-admin-overlay-edge='right']");
    await expect(menuAside).toBeVisible();
    const box = await menuAside.boundingBox();
    expect(box).toBeTruthy();
    if (box) {
      expect(box.x + box.width).toBeGreaterThan(300);
    }
    await page
      .getByRole("link", { name: /dashboard/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/dashboard/);
    expect(await pageOverflowPx(page)).toBeLessThanOrEqual(1);
  });

  test("ADM-R02 tablet 768: More opens right nav and users list does not spill sideways", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/users");
    await page.waitForLoadState("networkidle");
    await openOverlayNavFromMore(page);
    expect(await pageOverflowPx(page)).toBeLessThanOrEqual(1);
  });
});
