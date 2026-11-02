#!/usr/bin/env node
/**
 * Drive admin sign-in (throwaway local admin) and capture proof artifacts.
 * Requires: local admin+api up, doctor preferably green, Playwright browsers.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  ADMIN_URL,
  evidenceDir,
  writeVerdict,
} from "./lib.mjs";

const require = createRequire(import.meta.url);
const started = new Date().toISOString();
const dir = evidenceDir();
const shotPath = path.join(dir, "screenshots", "admin-signin.png");
const dumpPath = path.join(dir, "logs", "admin-signin-aria.txt");

const email = process.env.VERIFY_ADMIN_EMAIL ?? "admin@gogocash.co";
const password = process.env.VERIFY_ADMIN_PASSWORD ?? "1234";

let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  try {
    ({ chromium } = require("@playwright/test"));
  } catch (err) {
    console.error("Playwright not installed. From repo root: npm ci");
    console.error(String(err?.message || err));
    process.exit(2);
  }
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();

let drivePass = false;
let note = "";

try {
  await page.goto(`${ADMIN_URL}/signin`, { waitUntil: "networkidle", timeout: 60_000 });
  // Controlled React inputs: Playwright fill() often leaves React state empty
  // (native HTML5 "Please fill out this field" then GET-submits the form).
  // pressSequentially fires key events that update onChange.
  const emailBox = page.locator("#admin-signin-email");
  const passwordBox = page.locator("#admin-signin-password");
  await emailBox.click();
  await emailBox.fill("");
  await emailBox.pressSequentially(email, { delay: 15 });
  await passwordBox.click();
  await passwordBox.fill("");
  await passwordBox.pressSequentially(password, { delay: 15 });
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL(/\/(dashboard|brands)/, { timeout: 45_000 });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: shotPath, fullPage: true });
  const bodyText = (await page.locator("body").innerText()).slice(0, 4000);
  fs.writeFileSync(
    dumpPath,
    [`url: ${page.url()}`, `title: ${await page.title()}`, "", bodyText].join("\n"),
    "utf8",
  );
  drivePass = true;
  note = `landed ${page.url()}`;
  console.log(`PASS admin-signin → ${page.url()}`);
  console.log(`screenshot: ${shotPath}`);
} catch (err) {
  note = String(err?.message || err).slice(0, 500);
  console.error(`FAIL admin-signin: ${note}`);
  try {
    await page.screenshot({ path: shotPath, fullPage: true });
  } catch {
    // ignore secondary screenshot errors
  }
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
}

writeVerdict(
  dir,
  [
    `# Verdict: ${drivePass ? "PASS" : "FAIL"}`,
    `- Branch: see evidence dir name`,
    `- Feature: admin-signin`,
    `- Started: ${started}`,
    `- Finished: ${new Date().toISOString()}`,
    `- Doctor: (run doctor.mjs separately)`,
    `- Drive: ${drivePass ? "PASS" : "FAIL"}`,
    `- Artifacts: screenshots/admin-signin.png, logs/admin-signin-aria.txt`,
    `- Notes: ${note}`,
  ].join("\n"),
);

process.exit(drivePass ? 0 : 1);
