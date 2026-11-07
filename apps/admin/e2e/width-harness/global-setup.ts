import fs from "node:fs";
import path from "node:path";
import { chromium, type FullConfig } from "@playwright/test";

/**
 * Signs in to the MOCK admin once for the width harness (#5705 S8) and saves
 * the session for every test. Its own file, so the API-backed suite's saved
 * session (`admin-storage.json`) is never swapped for a mock one.
 */
export const WIDTH_AUTH_FILE = path.resolve(
  __dirname,
  "../../../../.e2e/admin-width-storage.json",
);

/** `next dev` compiles each route on its first request. */
const COLD_TIMEOUT = 240_000;
/** InternalMockBanner's label; the server draws it only in mock mode. */
const MOCK_BANNER = 'aria-label="Internal use only, mock data"';

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use?.baseURL;
  if (!baseURL) throw new Error("The width harness needs a baseURL.");
  fs.mkdirSync(path.dirname(WIDTH_AUTH_FILE), { recursive: true });

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL });

    // Before any sign-in: the harness clicks buttons that open panels, and
    // the mock password must never reach a real API.
    const signInPage = await context.request.get("/signin", {
      timeout: COLD_TIMEOUT,
    });
    if (!(await signInPage.text()).includes(MOCK_BANNER)) {
      throw new Error(
        "The width harness runs only on the mock admin: NEXT_PUBLIC_API_URL must be unset or empty.",
      );
    }

    // Sign in through NextAuth's own endpoints, before any page opens: one
    // CSRF token, then the credentials post with that token. An open sign-in
    // page asks for its own token at the same moment, and on a fresh browser
    // the two answers race for the CSRF cookie (the post then fails with
    // `csrf=true`).
    const csrf = await context.request.get("/api/auth/csrf", {
      timeout: COLD_TIMEOUT,
    });
    const { csrfToken } = (await csrf.json()) as { csrfToken: string };
    await context.request.post("/api/auth/callback/credentials", {
      form: {
        csrfToken,
        email: "admin@gogocash.co",
        password: "1234",
        json: "true",
      },
      timeout: COLD_TIMEOUT,
    });

    const page = await context.newPage();
    page.setDefaultTimeout(COLD_TIMEOUT);
    await page.goto("/dashboard");
    if (!new URL(page.url()).pathname.startsWith("/dashboard")) {
      throw new Error(
        `Signing in to the mock admin failed: /dashboard sent the browser to ${page.url()}.`,
      );
    }
    await context.storageState({ path: WIDTH_AUTH_FILE });
  } finally {
    await browser.close();
  }
}
