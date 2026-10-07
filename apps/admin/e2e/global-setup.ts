import fs from "node:fs";
import path from "node:path";
import { chromium, type FullConfig } from "@playwright/test";
import {
  clearAdminStorageSkip,
  writeAdminStorageSkip,
} from "../../../e2e/helpers/admin-storage-skip";

const AUTH_DIR = path.resolve(__dirname, "../../../.e2e");
const AUTH_FILE = path.join(AUTH_DIR, "admin-storage.json");

async function loginAdminStorage(baseURL: string): Promise<void> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${baseURL}/signin`);
    await page.getByLabel(/email/i).fill("admin@gogocash.co");
    await page.locator("#admin-signin-password").fill("1234");
    await page.getByRole("button", { name: /sign in|log in/i }).click();
    await page.waitForURL(/\/(dashboard|brands)/, { timeout: 60_000 });
    await page.context().storageState({ path: AUTH_FILE });
  } finally {
    await browser.close();
  }
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL =
    config.projects[0]?.use?.baseURL ??
    process.env.E2E_ADMIN_URL ??
    "http://localhost:3000";

  fs.mkdirSync(AUTH_DIR, { recursive: true });

  if (process.env.E2E_REUSE_ADMIN_STORAGE_STATE === "1") {
    if (!fs.existsSync(AUTH_FILE)) {
      throw new Error(
        `E2E_REUSE_ADMIN_STORAGE_STATE=1 requires an existing storage state at ${AUTH_FILE}`,
      );
    }
    return;
  }

  if (process.env.E2E_HOSTED_PREVIEW === "1") {
    try {
      await loginAdminStorage(baseURL);
      clearAdminStorageSkip(AUTH_FILE);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const reason =
        "Hosted preview: admin login storage state was not created " +
        `(${detail}). Admin UI specs skip because Cloudflare Access and/or ` +
        "missing preview seed accounts block headless sign-in; service tokens " +
        "stay off Depot until #2785 is closed and named keys are rotated.";
      writeAdminStorageSkip(AUTH_FILE, reason);
      console.warn(reason);
    }
    return;
  }

  await loginAdminStorage(baseURL);
}

export { AUTH_FILE };
