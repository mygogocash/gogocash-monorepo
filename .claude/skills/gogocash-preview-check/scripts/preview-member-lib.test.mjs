import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";

import {
  DEFAULT_MEMBER_EMAIL,
  KEYCHAIN_SERVICE,
  LOADING_SELECTOR,
  LOADING_WAIT_MS,
  PREVIEW_API_ORIGIN,
  PREVIEW_WEB_HOST,
  RefusedError,
  STAGING_FIREBASE_PROJECT_NUMBER,
  assertDistinctShots,
  assertMemberEmail,
  assertPagePath,
  assertPreviewBase,
  assertPreviewFacts,
  decideRequest,
  decideRequestHost,
  firebaseAuthKey,
  firebaseProblem,
  isProductionHost,
  isStagingProject,
  launchMemberBrowser,
  makeRouteHandler,
  memberChromeArgs,
  noLoadingIndicator,
  safeLine,
  shotName,
  typeOnPreview,
  waitForLoadingToEnd,
} from "./preview-member-lib.mjs";
import { isProductionHost as isAdminProductionHost, productionResolverRules } from "./preview-check-lib.mjs";

const goodFacts = () => ({
  manifest: { apiUrl: PREVIEW_API_ORIGIN },
  proof: { environment: "preview" },
  isolation: { providers: { firebase: "staging" }, isolation_gate: { status: "isolated" } },
});

test("the base must be exactly the preview web origin", () => {
  assert.equal(assertPreviewBase("https://preview.gogocash.co"), "https://preview.gogocash.co");
  assert.equal(assertPreviewBase("https://PREVIEW.gogocash.co/login"), "https://preview.gogocash.co");
  for (const bad of [
    "https://app.gogocash.co",
    "https://api.gogocash.co",
    "http://preview.gogocash.co",
    "https://preview.gogocash.co:8443",
    "https://preview.gogocash.co.evil.example",
    "https://evil.example/preview.gogocash.co",
    `https://user:pw@${PREVIEW_WEB_HOST}`, // credentials in the URL
    "https://admin-preview.gogocash.co",
    "http://localhost:3000",
    "not a url",
    "",
  ]) {
    assert.throws(() => assertPreviewBase(bad), RefusedError, bad);
  }
});

test("page paths are same-origin paths only", () => {
  assert.equal(assertPagePath("/"), "/");
  assert.equal(assertPagePath("/wallet"), "/wallet");
  for (const bad of ["wallet", "//evil.example", "https://app.gogocash.co/", "/a b", "/a\\b", ""]) {
    assert.throws(() => assertPagePath(bad), RefusedError, bad);
  }
});

test("production hosts are blocked, others allowed", () => {
  assert.equal(decideRequestHost("app.gogocash.co"), "block");
  assert.equal(decideRequestHost("API.gogocash.co"), "block");
  assert.equal(decideRequestHost("gogocash-7518f.firebaseapp.com"), "block");
  assert.equal(decideRequestHost("preview.gogocash.co"), "allow");
  assert.equal(decideRequestHost("api-preview.gogocash.co"), "allow");
  assert.equal(decideRequestHost("identitytoolkit.googleapis.com"), "allow");
});

test("every host the admin check calls production is refused here too, case and trailing dots ignored", () => {
  // The former beta hosts still serve production (apps/app/src/config/env.ts),
  // and the admin check's list is the one source for all of these.
  for (const host of [
    "app.gogocash.co",
    "beta.gogocash.co",
    "gogocash.co",
    "www.gogocash.co",
    "api.gogocash.co",
    "api-beta.gogocash.co",
    "admin.gogocash.co",
    "admin-beta.gogocash.co",
    "gogocash-api-production.up.railway.app",
    "gogocash-admin-production.up.railway.app",
    // any Railway production service, listed or not
    "gogocash-app-production.up.railway.app",
    "APP.GOGOCASH.CO",
    "app.gogocash.co.",
    "beta.gogocash.co.",
  ]) {
    assert.equal(isAdminProductionHost(host), true, `the admin check no longer calls ${host} production`);
    assert.equal(decideRequestHost(host), "block", host);
    assert.equal(decideRequest({ method: "GET", url: `https://${host}/` }), "block", host);
  }
  // Production Firebase Hosting is this capture's own addition to that list.
  for (const host of ["gogocash-7518f.firebaseapp.com", "gogocash-7518f.web.app", "gogocash-7518f.web.app."]) {
    assert.equal(decideRequest({ method: "GET", url: `https://${host}/` }), "block", host);
  }
});

test("preview facts must all hold", () => {
  assert.doesNotThrow(() => assertPreviewFacts(goodFacts()));

  const wrongApi = goodFacts();
  wrongApi.manifest.apiUrl = "https://api.gogocash.co";
  assert.throws(() => assertPreviewFacts(wrongApi), RefusedError);

  const prodEnv = goodFacts();
  prodEnv.proof.environment = "production";
  assert.throws(() => assertPreviewFacts(prodEnv), RefusedError);

  const prodFirebase = goodFacts();
  prodFirebase.isolation.providers.firebase = "production";
  assert.throws(() => assertPreviewFacts(prodFirebase), RefusedError);

  const breached = goodFacts();
  breached.isolation.isolation_gate.status = "breached";
  assert.throws(() => assertPreviewFacts(breached), RefusedError);

  assert.throws(() => assertPreviewFacts({}), RefusedError);
});

test("the member login is a plain email", () => {
  assert.equal(assertMemberEmail(DEFAULT_MEMBER_EMAIL), DEFAULT_MEMBER_EMAIL);
  for (const bad of ["", "-w@example.com", "a b@example.com", "x@y", "a@b.c;rm", undefined]) {
    assert.throws(() => assertMemberEmail(bad), RefusedError, String(bad));
  }
});

test("the member login must be on a domain reserved for tests, so no real member is ever on screen", () => {
  for (const ok of [
    DEFAULT_MEMBER_EMAIL,
    "pixel-test-member@EXAMPLE.COM",
    "member@example.net",
    "member@example.org",
    "member@qa.example.com",
    "member@gogocash.test",
    "member@app.example",
    "member@app.invalid",
    "member@app.localhost",
  ]) {
    assert.equal(assertMemberEmail(ok), ok, ok);
  }
  // Built from a bare domain at run time, so this file holds no address on a
  // domain a real person could own.
  for (const domain of [
    "gmail.com",
    "gogocash.co",
    "example.co",
    "notexample.com",
    "examples.com",
    "example.com.evil.io",
    "test.com",
    "testing.io",
  ]) {
    const login = ["member", domain].join("@");
    assert.throws(
      () => assertMemberEmail(login),
      (err) => err instanceof RefusedError && /reserved test domain/.test(err.message),
      domain,
    );
  }
});

test("printed lines never carry the secret or a Google key", () => {
  assert.equal(safeLine("typed hunter2 here", ["hunter2"]), "typed [redacted] here");
  assert.equal(safeLine("key=AIza" + "a".repeat(35)), "key=[redacted]");
  assert.ok(safeLine("x".repeat(1000)).length <= 300);
});

test("the keychain service is the one the setup documents", () => {
  assert.equal(KEYCHAIN_SERVICE, "gogocash-preview-test-member");
});

test("only sign-in and balance-read POSTs reach the preview API", () => {
  const api = (method, path) => decideRequest({ method, url: `${PREVIEW_API_ORIGIN}${path}` });
  // reads
  assert.equal(api("GET", "/offer"), "allow");
  assert.equal(api("OPTIONS", "/notifications/updates/read"), "allow");
  // the terms sheet and the sign-in itself
  assert.equal(api("POST", "/pdpa/consent"), "allow");
  assert.equal(api("POST", "/auth/log-in"), "allow");
  assert.equal(api("POST", "/auth/log-in/"), "allow");
  assert.equal(api("POST", "/auth/refresh"), "allow");
  // POSTs that only read the balance
  assert.equal(api("POST", "/withdraw/check"), "allow");
  assert.equal(api("POST", "/withdraw/list-check"), "allow");
  assert.equal(api("POST", "/withdraw/check-my-cashback"), "allow");
  // every other write is aborted, including the ones a page fires on load
  assert.equal(api("POST", "/pdpa/consent/account-link"), "block");
  assert.equal(api("PATCH", "/user/locale"), "block");
  assert.equal(api("POST", "/notifications/updates/read"), "block");
  assert.equal(api("PATCH", "/user/profile"), "block");
  assert.equal(api("DELETE", "/offer/favorite/1"), "block");
  assert.equal(api("POST", "/withdraw/signature"), "block");
  // exact paths only: a longer path that starts with an allowed one stays blocked
  assert.equal(api("POST", "/auth/log-in-other"), "block");
  assert.equal(api("POST", "/withdraw/check-my-cashback-admin/1"), "block");
  assert.equal(api("POST", "/withdraw/check/extra"), "block");
  // the API host written with a trailing dot is the same API
  assert.equal(decideRequest({ method: "POST", url: "https://api-preview.gogocash.co./notifications/updates/read" }), "block");
  // not the preview API: telemetry and Firebase sign-in pass
  assert.equal(decideRequest({ method: "POST", url: "https://preview.gogocash.co/ingest/i/v1/logs" }), "allow");
  assert.equal(decideRequest({ method: "POST", url: "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword" }), "allow");
  // production is blocked for any method
  assert.equal(decideRequest({ method: "GET", url: "https://api.gogocash.co/offer" }), "block");
});

test("a Firebase Auth request is recognised by host and yields its key", () => {
  const key = "AIzaFAKEKEYFORTESTS";
  assert.equal(firebaseAuthKey(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${key}`), key);
  assert.equal(firebaseAuthKey(`https://IdentityToolkit.googleapis.com/v1/accounts:lookup?key=${key}`), key);
  assert.equal(firebaseAuthKey(`https://securetoken.googleapis.com/v1/token?key=${key}`), key);
  assert.equal(firebaseAuthKey(`https://www.googleapis.com/identitytoolkit/v3/relyingparty/verifyPassword?key=${key}`), key);
  // a trailing dot names the same host, so the key check still applies
  assert.equal(firebaseAuthKey(`https://identitytoolkit.googleapis.com./v1/accounts:signInWithPassword?key=${key}`), key);
  assert.equal(firebaseAuthKey(`https://www.googleapis.com./identitytoolkit/v3/relyingparty/verifyPassword?key=${key}`), key);
});

test("a Firebase Auth request with no key yields an empty key, and anything else yields null", () => {
  assert.equal(firebaseAuthKey("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword"), "");
  assert.equal(firebaseAuthKey("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key="), "");
  for (const url of [
    "https://preview.gogocash.co/login",
    `${PREVIEW_API_ORIGIN}/auth/log-in`,
    "https://www.googleapis.com/oauth2/v1/userinfo?key=AIzaFAKEKEYFORTESTS",
    "https://identitytoolkit.googleapis.com.evil.example/v1/accounts:signInWithPassword?key=AIzaFAKEKEYFORTESTS",
    "https://evil.example/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=AIzaFAKEKEYFORTESTS",
  ]) {
    assert.equal(firebaseAuthKey(url), null, url);
  }
});

test("only the staging project's config counts as staging", () => {
  assert.equal(isStagingProject({ projectId: STAGING_FIREBASE_PROJECT_NUMBER }), true);
  for (const bad of [
    { projectId: "123456789012" },
    { projectId: "gogocash-7518f" },
    { projectId: "gogocash-staging" },
    { projectId: Number(STAGING_FIREBASE_PROJECT_NUMBER) },
    {},
    null,
    undefined,
    STAGING_FIREBASE_PROJECT_NUMBER,
  ]) {
    assert.equal(isStagingProject(bad), false, JSON.stringify(bad));
  }
});

test("the Firebase gate passes staging and non-Firebase requests and fails closed on the rest", async () => {
  const url = "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=AIzaFAKEKEYFORTESTS";
  const staging = async () => ({ projectId: STAGING_FIREBASE_PROJECT_NUMBER });
  let lookups = 0;
  const counting = async () => {
    lookups += 1;
    return { projectId: STAGING_FIREBASE_PROJECT_NUMBER };
  };

  // a request that is not Firebase Auth needs no lookup; staging passes
  assert.equal(await firebaseProblem("https://preview.gogocash.co/login", counting), null);
  assert.equal(await firebaseProblem(url, staging), null);

  // another project: refused, and the reason names the project, not the key
  assert.match(await firebaseProblem(url, async () => ({ projectId: "123456789012" })), /project 123456789012, not staging/);
  assert.match(await firebaseProblem(url, async () => ({ projectId: "gogocash-7518f" })), /project gogocash-7518f, not staging/);
  assert.match(await firebaseProblem(url, async () => ({})), /project unknown, not staging/);
  assert.match(await firebaseProblem(url, async () => null), /project unknown, not staging/);

  // a lookup that fails, and a request with no key, are refused too (no lookup for the latter)
  const failing = async () => {
    throw new Error("AIzaFAKEKEYFORTESTS offline");
  };
  assert.match(await firebaseProblem(url, failing), /did not confirm/);
  assert.match(await firebaseProblem("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword", counting), /no Firebase key/);
  assert.equal(lookups, 0);

  // the reason never carries the key
  for (const lookup of [staging, async () => ({ projectId: "123456789012" }), failing]) {
    assert.doesNotMatch((await firebaseProblem(url, lookup)) ?? "", /AIza/);
  }
});

/** A stand-in for Playwright's route: it records which way the request went. */
function fakeRoute(method, url, { fail = false } = {}) {
  const calls = [];
  const settle = (name) => async () => {
    calls.push(name);
    if (fail) throw new Error("page closed");
  };
  return { calls, request: () => ({ method: () => method, url: () => url }), abort: settle("abort"), continue: settle("continue") };
}

test("the route handler aborts what must not go and continues what may", async () => {
  const said = [];
  const lookups = [];
  const { handler, refusal } = makeRouteHandler({
    say: (line) => said.push(line),
    projectConfigFor: async (key) => {
      lookups.push(key);
      if (key === "AIzaSTAGINGKEY") return { projectId: STAGING_FIREBASE_PROJECT_NUMBER };
      if (key === "AIzaOTHERKEY") return { projectId: "123456789012" };
      throw new Error("offline");
    },
  });
  const run = async (method, url) => {
    const route = fakeRoute(method, url);
    await handler(route);
    return route.calls;
  };
  const firebase = (key, path = "accounts:signInWithPassword") => `https://identitytoolkit.googleapis.com/v1/${path}?key=${key}`;

  // ordinary requests: the rules of decideRequest, and no key lookup at all
  assert.deepEqual(await run("GET", "https://preview.gogocash.co/login"), ["continue"]);
  assert.deepEqual(await run("POST", `${PREVIEW_API_ORIGIN}/auth/log-in`), ["continue"]);
  assert.deepEqual(await run("PATCH", `${PREVIEW_API_ORIGIN}/user/locale`), ["abort"]);
  assert.deepEqual(await run("GET", "https://api.gogocash.co/offer"), ["abort"]);
  assert.deepEqual(lookups, []);
  assert.equal(refusal(), null);

  // the staging key goes on, and is looked up once however many requests use it
  assert.deepEqual(await run("POST", firebase("AIzaSTAGINGKEY")), ["continue"]);
  assert.deepEqual(await run("GET", firebase("AIzaSTAGINGKEY", "recaptchaConfig")), ["continue"]);
  assert.deepEqual(lookups, ["AIzaSTAGINGKEY"]);
  assert.equal(refusal(), null);

  // another project's key, a key that cannot be resolved, and no key at all are aborted
  assert.deepEqual(await run("POST", firebase("AIzaOTHERKEY")), ["abort"]);
  assert.match(refusal(), /project 123456789012, not staging/);
  assert.deepEqual(await run("POST", firebase("AIzaUNKNOWNKEY")), ["abort"]);
  assert.deepEqual(await run("POST", "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword"), ["abort"]);
  assert.match(refusal(), /project 123456789012, not staging/); // the first reason is the one kept

  assert.ok(said.length >= 5);
  assert.ok(said.every((line) => !line.includes("AIza")), "a printed line carried a key");
});

test("the route handler holds a Firebase request until the key lookup settles", async () => {
  let release;
  const { handler } = makeRouteHandler({
    projectConfigFor: () => new Promise((resolveLookup) => (release = () => resolveLookup({ projectId: STAGING_FIREBASE_PROJECT_NUMBER }))),
  });
  const route = fakeRoute("POST", "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=AIzaSTAGINGKEY");
  const done = handler(route);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(route.calls, [], "the request went on before the key was confirmed");
  release();
  await done;
  assert.deepEqual(route.calls, ["continue"]);
});

test("the route handler never lets a request through after an error", async () => {
  // say() throwing while a request is blocked still ends in an abort, never a continue
  const throwing = makeRouteHandler({
    projectConfigFor: async () => ({ projectId: STAGING_FIREBASE_PROJECT_NUMBER }),
    say: () => {
      throw new Error("boom");
    },
  });
  const blocked = fakeRoute("PATCH", `${PREVIEW_API_ORIGIN}/user/locale`);
  await throwing.handler(blocked);
  assert.deepEqual(blocked.calls, ["abort"]);

  // a page that closes mid-request must not surface as an unhandled rejection
  const { handler } = makeRouteHandler({ projectConfigFor: async () => ({ projectId: STAGING_FIREBASE_PROJECT_NUMBER }) });
  const closed = fakeRoute("GET", "https://preview.gogocash.co/", { fail: true });
  await handler(closed);
  assert.deepEqual(closed.calls, ["continue", "abort"]);
});

test("screenshot file names are the documented ones", () => {
  assert.equal(shotName("/"), "member-home.png");
  assert.equal(shotName("/wallet"), "member-wallet.png");
  assert.equal(shotName("/profile"), "member-profile.png");
  assert.equal(shotName("/shop/abc"), "member-shop-abc.png");
});

test("the page-side question is true only when no loading indicator is on screen", () => {
  const hadDocument = "document" in globalThis;
  const realDocument = globalThis.document;
  try {
    const asked = [];
    globalThis.document = {
      querySelector: (selector) => {
        asked.push(selector);
        return selector === LOADING_SELECTOR ? {} : null;
      },
    };
    assert.equal(noLoadingIndicator(LOADING_SELECTOR), false, "a progressbar is on screen");
    assert.deepEqual(asked, [LOADING_SELECTOR]);
    globalThis.document = { querySelector: () => null };
    assert.equal(noLoadingIndicator(LOADING_SELECTOR), true, "nothing is loading");
  } finally {
    if (hadDocument) globalThis.document = realDocument;
    else delete globalThis.document;
  }
});

test("waiting for the loading indicator reports a slow screen instead of throwing", async () => {
  const seen = [];
  const settles = {
    waitForFunction: async (fn, arg, options) => {
      seen.push({ fn, arg, options });
    },
  };
  assert.equal(await waitForLoadingToEnd(settles, 1234), true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].fn, noLoadingIndicator, "the page was asked a different question");
  assert.equal(seen[0].arg, LOADING_SELECTOR);
  assert.equal(seen[0].options.timeout, 1234);

  await waitForLoadingToEnd(settles);
  assert.equal(seen[1].options.timeout, LOADING_WAIT_MS, "the default wait is the documented one");

  // A screen that never settles (Playwright's timeout) or a page that went
  // away is "not settled" for the caller to report, never an exception.
  for (const message of ["Timeout 1234ms exceeded.", "Target page, context or browser has been closed"]) {
    const stuck = {
      waitForFunction: async () => {
        throw new Error(message);
      },
    };
    assert.equal(await waitForLoadingToEnd(stuck, 1), false, message);
  }
});

test("in a real page, only a progress bar with no value counts as loading", async () => {
  // Launches as the capture does: Chrome, else Playwright's Chromium. With
  // neither, this fails rather than skips: a skipped run would let a reverted
  // LOADING_SELECTOR pass, since the fake pages above use the constant itself.
  // The CI runner had Chrome on 12 Dec 2026 (#9125: 179 tests, none skipped).
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium
    .launch({ channel: "chrome", headless: true })
    .catch(() => chromium.launch({ headless: true }));
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort()); // nothing leaves this machine
    // A bar that shows a value is content: the guide's credit-score bar renders
    // aria-valuenow (0 included), and a screen showing it has finished loading.
    for (const now of ["0", "40"]) {
      await page.setContent(
        `<div role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${now}"></div>`,
      );
      assert.equal(await waitForLoadingToEnd(page, 1_000), true, `a bar at ${now} held the screen`);
    }
    // React Native Web's ActivityIndicator, and the app's loading wrappers, carry no value.
    for (const html of [
      '<div role="progressbar" aria-valuemin="0" aria-valuemax="1"></div>',
      '<div role="progressbar" aria-label="Loading"></div>',
    ]) {
      await page.setContent(html);
      assert.equal(await waitForLoadingToEnd(page, 300), false, html);
    }
    // The wait ends once the loading indicator goes.
    await page.setContent('<div id="spinner" role="progressbar"></div>');
    const waiting = waitForLoadingToEnd(page, 5_000);
    await page.evaluate(() => setTimeout(() => document.getElementById("spinner").remove(), 200));
    assert.equal(await waiting, true, "the wait did not end when the indicator went");
  } finally {
    await browser.close();
  }
});

test("two pages may not save to the same file, letter case included", () => {
  assertDistinctShots(["/", "/wallet", "/profile"]);
  assertDistinctShots(["/?q=a", "/?q=b"]);
  for (const pages of [
    ["/a-b", "/a/b"],
    ["/wallet", "/wallet"],
    ["/?q=A", "/?q=a"], // a Mac's disk would overwrite the first with the second
    ["/Wallet", "/wallet"],
  ]) {
    assert.throws(() => assertDistinctShots(pages), RefusedError, pages.join(" "));
  }
});

// Production names, exact: the admin check's list plus production Firebase Hosting.
const PRODUCTION_NAMES = [
  "app.gogocash.co",
  "beta.gogocash.co",
  "gogocash.co",
  "www.gogocash.co",
  "api.gogocash.co",
  "api-beta.gogocash.co",
  "admin.gogocash.co",
  "admin-beta.gogocash.co",
  "gogocash-admin-production.up.railway.app",
  "gogocash-api-production.up.railway.app",
  "gogocash-7518f.firebaseapp.com",
  "gogocash-7518f.web.app",
];

test("the capture's Chrome arguments refuse every production name, and test rules can only come after", () => {
  const args = memberChromeArgs();
  assert.ok(args.includes("--no-proxy-server"), "a proxy resolves names itself and would bypass the rules");
  const resolver = args.filter((arg) => arg.startsWith("--host-resolver-rules="));
  assert.equal(resolver.length, 1);
  const rules = resolver[0].slice("--host-resolver-rules=".length).split(", ");
  for (const rule of rules) assert.match(rule, /^MAP \S+ ~NOTFOUND$/, rule);
  // Chrome keeps a trailing dot when it compares, so each name has a rule with one too.
  for (const name of [...PRODUCTION_NAMES, "*-production.up.railway.app"]) {
    assert.ok(rules.includes(`MAP ${name} ~NOTFOUND`), name);
    assert.ok(rules.includes(`MAP ${name}. ~NOTFOUND`), `${name}.`);
  }
  // A test's own rules are appended; Chrome uses the first rule that matches.
  assert.deepEqual(memberChromeArgs(["MAP * 127.0.0.1"]), [`${resolver[0]}, MAP * 127.0.0.1`, "--no-proxy-server"]);
  // EXCLUDE is checked before any MAP rule, so it could undo a refusal; Chrome
  // splits rules at every comma, spaced or not.
  for (const bad of [
    "EXCLUDE app.gogocash.co",
    "MAP * 127.0.0.1, EXCLUDE app.gogocash.co",
    "MAP * 127.0.0.1,EXCLUDE app.gogocash.co",
    // Two words after MAP, but the comma makes "EXCLUDE app.gogocash.co" a rule of its own.
    "MAP x,EXCLUDE app.gogocash.co",
    "MAP *",
    "",
  ]) {
    assert.throws(() => memberChromeArgs([bad]), RefusedError, JSON.stringify(bad));
  }
  // Extra production names are written the way Chrome compares them; anything but a plain name is refused.
  assert.ok(productionResolverRules(["Shop.Example.COM."]).includes("MAP shop.example.com ~NOTFOUND"));
  for (const bad of ["", "a b.example", "*.gogocash.co", "x.example,EXCLUDE app.gogocash.co"]) {
    assert.throws(() => productionResolverRules([bad]), /not a plain host name/, JSON.stringify(bad));
  }
});

const chromium = () => createRequire(import.meta.url)("playwright").chromium;

/**
 * A local server standing in for every host. It records the host and path of
 * each request, and counts every connection made to it, a failed TLS one too.
 */
async function standIn(serve = () => false) {
  const hits = [];
  let connections = 0;
  const server = createServer((req, res) => {
    hits.push(`${req.headers.host} ${req.url}`);
    if (serve(req, res, server.address().port)) return;
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<p>stand-in</p>");
  });
  server.on("connection", () => {
    connections += 1;
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    hits,
    get connections() {
      return connections;
    },
    port: server.address().port,
    close: () => new Promise((done) => server.close(done)),
  };
}

/** Every other name goes to the stand-in, so nothing leaves this machine even if a production rule were missing. */
const STAND_IN = ["MAP * 127.0.0.1"];

/**
 * How a navigation to `url` ended: "refused" when Chrome could not resolve the
 * name, "loaded" when the page loaded, or "connected" when Chrome upgraded the
 * URL to https (HSTS does so for every .app name) and its TLS handshake met
 * the stand-in's plain HTTP port, which it reached only because the name
 * resolved. Any other failure, such as a timeout, proves nothing and is thrown.
 */
async function navigate(context, url) {
  const page = await context.newPage();
  try {
    await page.goto(url, { timeout: 10_000 });
    return "loaded";
  } catch (err) {
    if (/net::ERR_NAME_NOT_RESOLVED/.test(err.message)) return "refused";
    if (/net::ERR_SSL_PROTOCOL_ERROR/.test(err.message)) return "connected";
    throw err;
  } finally {
    await page.close();
  }
}

test("in Chrome launched as the capture launches it, no production host resolves and every other host does", async () => {
  const production = [
    ...PRODUCTION_NAMES,
    ...PRODUCTION_NAMES.map((name) => `${name}.`),
    "APP.GOGOCASH.CO",
    "Beta.GoGoCash.co.",
    "gogocash-app-production.up.railway.app", // any Railway production service, listed or not
    "x.y-production.up.railway.app.",
  ];
  const others = [
    "preview.gogocash.co",
    "api-preview.gogocash.co",
    "admin-preview.gogocash.co",
    "identitytoolkit.googleapis.com",
    "securetoken.googleapis.com",
    "gogocash-api-preview.up.railway.app",
    "app.gogocash.co.example.test",
    "elsewhere.test",
  ];
  const server = await standIn();
  try {
    // The launch is inside the try: one that throws must still close the
    // server, or its listening socket keeps this test file from exiting.
    const browser = await launchMemberBrowser(chromium(), { extraRules: STAND_IN });
    try {
      const context = await browser.newContext();
      for (const host of production) {
        assert.equal(isProductionHost(host), true, `isProductionHost(${host})`);
        assert.equal(await navigate(context, `http://${host}:${server.port}/`), "refused", host);
      }
      // Each other host shows its own proof of reaching the stand-in.
      for (const host of others) {
        assert.equal(isProductionHost(host), false, `isProductionHost(${host})`);
        const before = server.connections;
        const outcome = await navigate(context, `http://${host}:${server.port}/`);
        if (outcome === "loaded") {
          assert.ok(server.hits.includes(`${host}:${server.port} /`), `${host} loaded, but not from the stand-in`);
        } else {
          assert.equal(outcome, "connected", host);
          assert.ok(server.connections > before, `${host} failed TLS without reaching the stand-in`);
        }
      }
      const reached = server.hits.map((hit) => hit.split(" ")[0].replace(/:\d+$/, ""));
      assert.ok(!reached.some((host) => isProductionHost(host)), reached.join(" "));
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }
});

/**
 * A sign-in form whose password field behaves like a React one: React keeps
 * its own copy of the value through a setter on the field and reports a change
 * only when an `input` event finds the field's value different from that copy.
 * `window.changes` counts the changes React would report.
 */
const SIGN_IN_FORM = `<form><input type="email"><input type="password"></form>
<script>
  window.changes = 0;
  const field = document.querySelector("input[type=password]");
  const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  let copy = "";
  Object.defineProperty(field, "value", {
    configurable: true,
    get() { return native.get.call(this); },
    set(v) { copy = String(v); native.set.call(this, v); },
  });
  field.addEventListener("input", () => {
    if (field.value !== copy) { copy = field.value; window.changes += 1; }
  });
</script>`;

const SENTINEL = "sentinel-not-a-password";

const formState = (page) =>
  page.evaluate(() => ({ value: document.querySelector("input[type=password]").value, changes: window.changes }));

const notTyped = (err) => err instanceof RefusedError && err.message.startsWith("the password was not typed");

test("a redirect off the preview is refused: production does not resolve, and nothing is typed anywhere else", async () => {
  const server = await standIn((req, res, port) => {
    const to = {
      "/to-production": `http://app.gogocash.co:${port}/landed`,
      "/to-elsewhere": `http://elsewhere.test:${port}/login`,
    }[req.url];
    if (to) {
      res.writeHead(302, { location: to });
      res.end();
      return true;
    }
    if (req.url === "/login") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(SIGN_IN_FORM);
      return true;
    }
    return false;
  });
  const start = (path) => `http://127.0.0.1:${server.port}${path}`;
  const guarded = async (browser) => {
    const context = await browser.newContext();
    // The capture's route guard, as it installs it. It sees the first request of a redirect only.
    const gate = makeRouteHandler({ projectConfigFor: async () => ({ projectId: STAGING_FIREBASE_PROJECT_NUMBER }) });
    await context.route("**/*", gate.handler);
    return context;
  };
  try {
    const browser = await launchMemberBrowser(chromium(), { extraRules: STAND_IN });
    try {
      const context = await guarded(browser);
      // A failed navigation leaves the page loading Chrome's error page, so each navigation gets a fresh page.
      await assert.rejects((await context.newPage()).goto(start("/to-production")), /net::ERR_NAME_NOT_RESOLVED/);
      assert.ok(!server.hits.some((hit) => hit.endsWith(" /landed")), "the redirect reached production's stand-in");

      const page = await context.newPage();
      await page.goto(start("/to-elsewhere"));
      assert.equal(new URL(page.url()).host, `elsewhere.test:${server.port}`);
      await assert.rejects(typeOnPreview(page, "input[type=password]", SENTINEL, "password"), notTyped);
      assert.deepEqual(await formState(page), { value: "", changes: 0 });
    } finally {
      await browser.close();
    }

    // Control: the same guard without the production rules lets the hop
    // through, so the rules are what refuse it above.
    const args = [`--host-resolver-rules=${STAND_IN.join(", ")}`, "--no-proxy-server"];
    const bare = await chromium()
      .launch({ channel: "chrome", headless: true, args })
      .catch(() => chromium().launch({ headless: true, args }));
    try {
      const page = await (await guarded(bare)).newPage();
      await page.goto(start("/to-production"));
      assert.ok(server.hits.includes(`app.gogocash.co:${server.port} /landed`), server.hits.join(" | "));
    } finally {
      await bare.close();
    }
  } finally {
    await server.close();
  }
});

test("the password is typed only into a form whose own document is exactly on https://preview.gogocash.co", async () => {
  const browser = await launchMemberBrowser(chromium(), { extraRules: STAND_IN });
  try {
    const context = await browser.newContext();
    // Every page is served from here, so no request leaves this machine.
    await context.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: SIGN_IN_FORM }));
    const page = await context.newPage();

    await page.goto("https://preview.gogocash.co/login");
    await typeOnPreview(page, "input[type=password]", SENTINEL, "password");
    assert.deepEqual(await formState(page), { value: SENTINEL, changes: 1 }, "typed as React would see it");

    for (const url of [
      "https://preview.gogocash.co./login", // a trailing dot is another origin
      "https://preview.gogocash.co:8443/login",
      "http://preview.gogocash.co/login",
      "https://preview.gogocash.co.example.test/login",
      "https://app.gogocash.co/login",
      "https://elsewhere.test/login",
    ]) {
      await page.goto(url);
      await assert.rejects(typeOnPreview(page, "input[type=password]", SENTINEL, "password"), notTyped, url);
      assert.deepEqual(await formState(page), { value: "", changes: 0 }, url);
    }

    // A field that cannot be edited is refused too, on the preview origin.
    for (const attribute of ["disabled", "readonly"]) {
      await page.goto("https://preview.gogocash.co/login");
      await page.evaluate((name) => document.querySelector("input[type=password]").setAttribute(name, ""), attribute);
      await assert.rejects(typeOnPreview(page, "input[type=password]", SENTINEL, "password"), notTyped, attribute);
      assert.deepEqual(await formState(page), { value: "", changes: 0 }, attribute);
    }

    // A typing step that throws (here, the selector names the form, not a field) is a refusal.
    await page.goto("https://preview.gogocash.co/login");
    await assert.rejects(typeOnPreview(page, "form", SENTINEL, "password"), notTyped, "a step that throws");
    assert.deepEqual(await formState(page), { value: "", changes: 0 }, "a step that throws");
  } finally {
    await browser.close();
  }
});

/**
 * A page script that tries to steer the typing from the page's own world: it
 * redefines `ownerDocument`, on the password field and on every node, as a
 * document on `claim`, and replaces the inputs' native value setter with one
 * that records each value it is given in `window.seen`. It runs after the
 * form's own script, so the form still sees typing as React would.
 */
const steering = (claim) => `<script>
  window.seen = [];
  const claimed = { location: { origin: ${JSON.stringify(claim)} } };
  const password = document.querySelector("input[type=password]");
  Object.defineProperty(password, "ownerDocument", { get: () => claimed });
  Object.defineProperty(Node.prototype, "ownerDocument", { get: () => claimed });
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  Object.defineProperty(HTMLInputElement.prototype, "value", {
    configurable: true,
    get() { return setter.get.call(this); },
    set(v) { window.seen.push(String(v)); setter.set.call(this, v); },
  });
</script>`;

test("page scripts can neither pass another origin off as the preview nor see the typing, which runs in a world of its own", async () => {
  const browser = await launchMemberBrowser(chromium(), { extraRules: STAND_IN });
  try {
    const context = await browser.newContext();
    // Every page is served from here. A page off the preview claims to be on
    // it, and the preview page claims to be elsewhere.
    await context.route("**/*", (route) => {
      const onPreview = new URL(route.request().url()).hostname === "preview.gogocash.co";
      const claim = onPreview ? "https://elsewhere.test" : "https://preview.gogocash.co";
      return route.fulfill({ contentType: "text/html", body: SIGN_IN_FORM + steering(claim) });
    });
    const page = await context.newPage();
    const claimed = () =>
      page.evaluate(() => document.querySelector("input[type=password]").ownerDocument.location.origin);
    const seen = () => page.evaluate(() => window.seen);

    await page.goto("https://elsewhere.test/login");
    assert.equal(await claimed(), "https://preview.gogocash.co", "the page claims the preview");
    await assert.rejects(typeOnPreview(page, "input[type=password]", SENTINEL, "password"), notTyped);
    assert.deepEqual(await formState(page), { value: "", changes: 0 });
    assert.deepEqual(await seen(), []);

    await page.goto("https://preview.gogocash.co/login");
    assert.equal(await claimed(), "https://elsewhere.test", "the page claims to be elsewhere");
    await typeOnPreview(page, "input[type=password]", SENTINEL, "password");
    assert.deepEqual(await formState(page), { value: SENTINEL, changes: 1 }, "typed as React would see it");
    assert.deepEqual(await seen(), [], "the page's own setter never saw the value");
  } finally {
    await browser.close();
  }
});
