// Loads exported routes in Chrome and reports hydration and CSP problems.
// Usage: node hydrate-check.mjs <baseUrl> <scenario: guest|en|signedin> <path>...
import { chromium } from "playwright";

const [base, scenario, ...paths] = process.argv.slice(2);
const browser = await chromium.launch({ channel: "chrome" });

for (const route of paths) {
  const context = await browser.newContext({
    locale: "th-TH",
    viewport: { width: 390, height: 844 },
    colorScheme: scenario === "dark" ? "dark" : "light",
  });
  if (scenario === "signedin") {
    await context.addInitScript(() =>
      localStorage.setItem(
        "gogocash.mobile.session.v1",
        JSON.stringify({ access_token: "spike-fake-token", _id: "spike-user", name: "Spike" }),
      ),
    );
  }
  if (scenario === "en") {
    await context.addInitScript(() => localStorage.setItem("gogocash.locale", "en"));
  }
  const page = await context.newPage();
  const errors = [];
  const csp = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning") errors.push(msg.text().slice(0, 220));
  });
  page.on("pageerror", (err) => errors.push(`pageerror: ${String(err.message).slice(0, 220)}`));
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__csp.push(`${e.violatedDirective} ${e.blockedURI} ${e.sample || ""}`.slice(0, 200));
    });
  });
  // Tag every server-rendered element. React 19 does not patch extra attributes
  // while hydrating, so a tagged node that is still in the DOM afterwards was
  // adopted from the server HTML; a subtree React threw away and client-rendered
  // comes back untagged.
  let ssrElements = 0;
  await page.route(base + route, async (intercepted) => {
    const upstream = await intercepted.fetch();
    let html = await upstream.text();
    const [head, body = ""] = html.split('<div id="root">');
    const tagged = body.replace(/<(div|span|a|img|input|h[1-6]|p|section)(\s|>)/g, (m, tag, rest) => {
      ssrElements += 1;
      return `<${tag} data-ssr="1"${rest}`;
    });
    html = `${head}<div id="root">${tagged}`;
    await intercepted.fulfill({ response: upstream, body: html });
  });
  const t0 = Date.now();
  const response = await page.goto(base + route, { waitUntil: "domcontentloaded" });
  const ssrHasRoot = ssrElements > 0;
  await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const state = await page.evaluate(() => ({
    ssrNodesKept: document.querySelectorAll("[data-ssr]").length,
    nodesNow: document.querySelectorAll("#root *").length,
    // Background colour of the first full-screen view, to spot a light server
    // style that hydration adopted on a dark-mode visit.
    rootBg: getComputedStyle(document.querySelector("#root > div > div") || document.body).backgroundColor,
    bodyBgSample: [...document.querySelectorAll("#root div")]
      .slice(0, 40)
      .map((el) => getComputedStyle(el).backgroundColor)
      .filter((c) => c !== "rgba(0, 0, 0, 0)")
      .slice(0, 4),
    title: document.title,
    url: location.pathname,
    textLen: (document.querySelector("#root")?.innerText || "").length,
    csp: window.__csp,
  }));
  const hydrationErrors = errors.filter((e) => /418|423|425|Hydration|hydrat|did not match/i.test(e));
  console.log(
    JSON.stringify({
      scenario,
      route,
      status: response.status(),
      ms: Date.now() - t0,
      ssrHasRoot,
      ssrElements,
      ...state,
      hydrationErrors: hydrationErrors.slice(0, 3),
      otherErrors: errors.filter((e) => !hydrationErrors.includes(e)).slice(0, 4),
    }),
  );
  await context.close();
}
await browser.close();
