// First-load comparison under throttling (4x CPU, ~1.6 Mbps / 150 ms RTT).
// Usage: node perf-check.mjs <label> <baseUrl> <path>...
// Reports FCP, LCP, the moment #root shows >150 chars of text, load, and the
// bytes transferred for the HTML document and for all scripts.
import { chromium } from "playwright";

const [label, base, ...paths] = process.argv.slice(2);
const browser = await chromium.launch({ channel: "chrome" });
for (const route of paths) {
  const runs = [];
  for (let i = 0; i < 3; i += 1) {
    const context = await browser.newContext({ locale: "th-TH", viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    let htmlBytes = 0;
    let jsBytes = 0;
    const types = new Map();
    cdp.on("Network.responseReceived", (e) => types.set(e.requestId, e.type));
    cdp.on("Network.loadingFinished", (e) => {
      const t = types.get(e.requestId);
      if (t === "Document") htmlBytes += e.encodedDataLength;
      if (t === "Script") jsBytes += e.encodedDataLength;
    });
    await page.addInitScript(() => {
      window.__lcp = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__lcp = entry.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
      window.__textAt = 0;
      const poll = () => {
        const root = document.getElementById("root");
        if (root && (root.innerText || "").length > 150) {
          window.__textAt = performance.now();
          return;
        }
        requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    });
    await page.goto(base + route, { waitUntil: "load", timeout: 120000 });
    await page.waitForTimeout(1500);
    const m = await page.evaluate(() => ({
      fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0,
      lcp: window.__lcp,
      textAt: window.__textAt,
      load: performance.getEntriesByType("navigation")[0]?.loadEventEnd ?? 0,
    }));
    runs.push({ ...m, htmlBytes, jsBytes });
    await context.close();
  }
  const median = (key) => runs.map((r) => r[key]).sort((a, b) => a - b)[1];
  console.log(
    JSON.stringify({
      label,
      route,
      fcp: Math.round(median("fcp")),
      lcp: Math.round(median("lcp")),
      textVisible: Math.round(median("textAt")),
      load: Math.round(median("load")),
      htmlKB: Math.round(median("htmlBytes") / 1024),
      jsKB: Math.round(median("jsBytes") / 1024),
    }),
  );
}
await browser.close();
