import { expect, test, type Locator, type Page } from "@playwright/test";

function requireLoopbackOrigin(baseURL: string | undefined): string {
  if (!baseURL)
    throw new Error("#1540 proof requires an explicit app baseURL.");
  const url = new URL(baseURL);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error(`#1540 proof refuses non-loopback origin: ${url.origin}`);
  }
  return url.origin;
}

async function requiredBox(locator: Locator, label: string) {
  await expect(locator, `${label} should render`).toBeVisible();
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${label} did not produce browser geometry.`);
  return box;
}

async function blockExternalTraffic(
  page: Page,
  baseURL: string | undefined,
): Promise<void> {
  const appOrigin = requireLoopbackOrigin(baseURL);
  await page.route("**/*", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin === appOrigin) {
      await route.continue();
      return;
    }
    await route.abort("blockedbyclient");
  });
}

test.describe("home shortcut rail scroll cue (#1540)", () => {
  test("clips the next phone pill at the edge and fits the tablet row", async ({
    baseURL,
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "backend-mobile",
      "one mobile-engine geometry proof is sufficient",
    );
    await blockExternalTraffic(page, baseURL);

    await page.setViewportSize({ height: 812, width: 375 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const rail = page.getByTestId("browse-shortcuts-scroll-viewport");
    const firstPill = page.getByRole("link", { name: "Explore Brand" });
    const clippedPill = page.getByRole("link", { name: "Fashion" });
    const [phoneRail, first, clipped] = await Promise.all([
      requiredBox(rail, "shortcut rail"),
      requiredBox(firstPill, "first shortcut pill"),
      requiredBox(clippedPill, "clipped shortcut pill"),
    ]);
    const phoneRailRight = phoneRail.x + phoneRail.width;

    expect(first.x).toBeGreaterThan(phoneRail.x);
    expect(clipped.x).toBeLessThan(phoneRailRight);
    expect(clipped.x + clipped.width).toBeGreaterThan(phoneRailRight);
    await expect
      .poll(() =>
        rail.evaluate((node) => ({
          clientWidth: node.clientWidth,
          scrollWidth: node.scrollWidth,
        })),
      )
      .toMatchObject({ clientWidth: phoneRail.width });
    expect(
      await rail.evaluate((node) => node.scrollWidth > node.clientWidth),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);

    await page.setViewportSize({ height: 900, width: 900 });
    const lastPill = page.getByRole("link", { name: "Health & Beauty" });
    const [tabletRail, last] = await Promise.all([
      requiredBox(rail, "tablet shortcut rail"),
      requiredBox(lastPill, "last tablet shortcut pill"),
    ]);
    expect(last.x + last.width).toBeLessThanOrEqual(
      tabletRail.x + tabletRail.width + 1,
    );
    expect(
      await rail.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
  });
});
