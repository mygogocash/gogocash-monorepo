import { expect } from "@playwright/test";
import { actionableMessages, attachPageErrorCollector } from "../../../e2e/attachPageErrorCollector";
import { PAGE_READY_TIMEOUT_MS, test } from "./helpers";

/**
 * Console lines the page gets from Cloudflare's edge, not from this app
 * (#5990). Neither script is in this repo or in our build: Cloudflare adds
 * both to the HTML it serves, and it serves the WebMCP bridge itself.
 */
const CLOUDFLARE_EDGE_WARNINGS = [
  // The WebMCP bridge (<script src="/.webmcp/bridge.js">) warns in every
  // browser that has no document.modelContext.
  "[webmcp-interceptor] document.modelContext is not available",
];
// JavaScript Detections adds one inline script to each HTML response. Its hash
// changes per request, so the hash-based script-src can never admit it and the
// browser refuses it. Whether to turn detections off or to widen the CSP is an
// open founder decision on #5990. The refusal reads differently in Chromium
// and in WebKit. Delete this and the count check below once it is decided.
const CLOUDFLARE_INLINE_SCRIPT_REFUSALS = [
  "Executing inline script violates the following Content Security Policy directive",
  "Refused to execute a script because its hash, its nonce, or 'unsafe-inline' does not appear in the script-src directive",
];

// Printed by the Expo dev server (the local stack) only. React Navigation
// guards it with NODE_ENV !== "production", so a production build such as
// preview's never prints it. useScreenFocused reads navigation.isFocused() in
// its first render.
const EXPO_DEV_SERVER_WARNINGS = [
  "navigation.isFocused() was called while rendering the screen",
];

test.describe("non-functional checks", () => {
  test.use({ viewport: { width: 2048, height: 1005 } });

  test("NF-01 API URL env is backend mode on public home", async ({ page }) => {
    await page.goto("/");
    const apiUrl = await page.evaluate(() => {
      return (window as unknown as { process?: { env?: Record<string, string> } }).process?.env
        ?.EXPO_PUBLIC_API_URL;
    });
    await expect(
      page.getByRole("link", { name: /Top Brands/i }).first(),
    ).toBeVisible({ timeout: PAGE_READY_TIMEOUT_MS });
    if (apiUrl) {
      expect(apiUrl).toMatch(/^https?:\/\//);
    }
  });

  test("NF-02 home route has no actionable console errors", async ({ page }) => {
    const { messages } = attachPageErrorCollector(page, { consoleWarnings: true });
    await page.goto("/", { waitUntil: "networkidle" });

    // Cloudflare adds one inline script per response. A second refusal is an
    // inline script of ours that the CSP hash list does not cover.
    const refusals = messages.filter((message) =>
      CLOUDFLARE_INLINE_SCRIPT_REFUSALS.some((known) =>
        message.includes(known),
      ),
    );
    expect(refusals.length).toBeLessThanOrEqual(1);
    if (refusals.length > 0) {
      test.info().annotations.push({
        type: "known-issue",
        description:
          "#5990: tolerated the Cloudflare inline-script CSP refusal (one per page load)",
      });
    }

    expect(
      actionableMessages(messages, [
        ...CLOUDFLARE_EDGE_WARNINGS,
        ...CLOUDFLARE_INLINE_SCRIPT_REFUSALS,
        ...EXPO_DEV_SERVER_WARNINGS,
      ]),
    ).toEqual([]);
  });
});
