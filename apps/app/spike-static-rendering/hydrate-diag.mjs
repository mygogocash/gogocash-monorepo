// Dev-build diagnosis: print the full React hydration mismatch messages.
// Usage: node hydrate-diag.mjs <baseUrl> <path>...
import { chromium } from "playwright";

const [base, ...paths] = process.argv.slice(2);
const browser = await chromium.launch({ channel: "chrome" });
for (const route of paths) {
  const context = await browser.newContext({ locale: "th-TH", viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const messages = [];
  page.on("console", (msg) => {
    const text = msg.text();
    if (/hydrat|did not match|418|server rendered/i.test(text)) messages.push(text.slice(0, 2500));
  });
  page.on("pageerror", (err) => {
    if (/hydrat|418/i.test(err.message)) messages.push(`pageerror: ${err.message.slice(0, 2500)}`);
  });
  await page.goto(base + route, { waitUntil: "networkidle", timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(2000);
  console.log(`\n===== ${route}: ${messages.length} hydration message(s)`);
  for (const m of messages.slice(0, 2)) console.log(m, "\n-----");
  await context.close();
}
await browser.close();
