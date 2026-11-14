/**
 * Proves the web export's nginx routing on a real nginx (#4020 slice 3, Part 1).
 *
 * Renders nginx.conf.template with render-nginx-conf.mjs, starts it in
 * nginx:alpine over a fixture shaped like Expo's static export, and requests
 * each case over HTTP. `--mode static` (the default) is the routing this slice
 * adds and must pass. `--mode single` is today's unmodified config on the same
 * cases: it fails where a static export needs the new routing, which is the
 * answer to the spike's F8 (docs/superpowers/plans/2026-10-24-web-static-rendering.md).
 *
 * Whatever a case expects, every 3xx Location is also resolved the way a browser
 * does, against the app's origin, and must stay on it: a Location that looks
 * relative can still leave (a browser reads `/\evil.example` as `//evil.example`).
 *
 *   npm run check:static-routes -w @gogocash/mobile [-- --mode single]
 *
 * Needs a reachable Docker daemon and pulls nothing but nginx:alpine. One
 * container runs for the check and is removed when it ends. No image,
 * Dockerfile or deploy uses the static config yet.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const IMAGE = "nginx:alpine";
const ID = "000000000000000000000001"; // a Mongo id the fixture's build does not hold
const APP_ORIGIN = "https://app.gogocash.co"; // what a redirect's Location is resolved against

/**
 * What Expo's static export emits that routing has to cope with (spike F8 and
 * F9; the names are the ones @expo/cli's getHtmlFiles writes).
 */
const FIXTURE = [
  "index.html",
  "shops.html",
  "+not-found.html",
  "_shell.html",
  "spend.html", // beside a spend/ directory that has no index.html
  "spend/confirm.html",
  "wallet.html",
  "wallet/history.html",
  "category/index.html", // directory pages, no category.html or legal.html
  "legal/index.html",
  "category/Beauty.html", // a category and a legal document the build rendered
  "legal/terms-of-service.html",
  "(tabs)/shops.html", // route-group copy
  "dev/dual-pane-preview.html",
  "shop/known.html", // a shop id the build rendered
  "_md/index.md", // markdown twins
  "_md/faqs.md",
];

const MARKDOWN = { accept: "text/markdown" };
/** A body names its file (`file`) or is nginx's own error page (`plain`). */
const CASES = [
  { path: "/", status: 200, file: "index.html" },
  { path: "/shops", status: 200, file: "shops.html" },
  { path: "/spend", status: 200, file: "spend.html" },
  { path: "/wallet", status: 200, file: "wallet.html" },
  { path: "/category", status: 200, file: "category/index.html" },
  { path: "/legal", status: 200, file: "legal/index.html" },
  { path: "/shops/", status: 301, location: "/shops" },
  { path: "/shops/?tab=new", status: 301, location: "/shops?tab=new" },
  { path: "/spend/", status: 301, location: "/spend" }, // a directory with no index.html
  { path: "/category/", status: 301, location: "/category" }, // a directory with one: one redirect, then 200
  { path: "//evil.example/", status: 301, location: "/evil.example" }, // never a protocol-relative Location
  // A browser reads `/\evil.example` as `//evil.example`, so a redirect that copies a backslash back leaves the
  // origin. The redirect refuses a backslash (sent as %5C, and raw: Node's http does not encode it) and a `?`
  // (an encoded %3F would become a query), so none of these redirect. Each is the not-found page.
  { path: "/%5Cevil.example/", status: 404, file: "+not-found.html" },
  { path: "/\\evil.example/", status: 404, file: "+not-found.html" },
  { path: "/%5Cevil.example/?next=1", status: 404, file: "+not-found.html" },
  { path: "/%5Cgogocash.co@evil.example/", status: 404, file: "+not-found.html" },
  { path: "/a%3Fb/", status: 404, file: "+not-found.html" },
  // The class lets a CR/LF through to the redirect. rewrite escapes it: one Location, no header of the visitor's.
  { path: "/%0D%0ASet-Cookie:%20injected=1/", status: 301, location: "/%0D%0ASet-Cookie:%20injected=1" },
  { path: "/faqs/", status: 301, location: "/faqs" },
  { path: "/faqs/", ...MARKDOWN, status: 200, file: "_md/faqs.md" }, // the twin comes before the redirect
  { path: "/", ...MARKDOWN, status: 200, file: "_md/index.md" },
  { path: "/garbage", status: 404, file: "+not-found.html" },
  { path: "/(tabs)/shops", status: 404, file: "+not-found.html" },
  { path: "/%28tabs%29/shops", status: 404, file: "+not-found.html" },
  { path: "/dev/dual-pane-preview", status: 404, file: "+not-found.html" },
  { path: "/shop/known", status: 200, file: "shop/known.html" },
  { path: `/shop/${ID}`, status: 200, file: "_shell.html" },
  { path: `/quest/${ID}`, status: 200, file: "_shell.html" },
  { path: `/gototrack/merchant/${ID}`, status: 200, file: "_shell.html" },
  // Ids made at run time (the Plan's amendment of 14 Nov): the shell, never a 404. A page the build rendered keeps its own.
  { path: "/go/Ab3_x-9Zq1Qw", status: 200, file: "_shell.html" },
  { path: "/catalog/product/any-slug", status: 200, file: "_shell.html" },
  { path: "/compare/any", status: 200, file: "_shell.html" },
  { path: "/category/Beauty", status: 200, file: "category/Beauty.html" },
  { path: "/legal/terms-of-service", status: 200, file: "legal/terms-of-service.html" },
  { path: "/category/Gadgets", status: 200, file: "_shell.html" },
  { path: "/legal/some-doc", status: 200, file: "_shell.html" },
  // A name a person typed can hold a space, an ampersand or a dot. A name ending in .map, in any case, stays the guard's 404.
  { path: "/category/Health%20%26%20Beauty", status: 200, file: "_shell.html" },
  { path: "/category/v1.5", status: 200, file: "_shell.html" },
  { path: "/legal/v1.5", status: 200, file: "_shell.html" },
  { path: "/catalog/product/a.b", status: 200, file: "_shell.html" },
  ...["/go/x.map", "/category/x.map", "/category/x.MAP", "/legal/x.map", "/catalog/product/x.map"].map((path) => ({
    path,
    status: 404,
    plain: true,
  })),
  // The rule is no broader than its prefixes: a made-up code holds no dot, an id is one segment, and the prefix is
  // matched whole and in its own case. nginx resolves a traversal before it picks a rule, so none reaches the shell.
  ...[
    "/go/a.b",
    "/go/a/b",
    "/category/a/b",
    "/goal/x",
    "/shopping/x",
    `/Shop/${ID}`,
    "/Category/Beauty",
    "/shop/a%2Fb",
    "/shop/..%2Fdev%2Fdual-pane-preview",
    "/shop/%2e%2e/dev/dual-pane-preview",
    "/category/..%2Fdev%2Fdual-pane-preview",
  ].map((path) => ({ path, status: 404, file: "+not-found.html" })),
  { path: `/shop/${ID}/`, status: 301, location: `/shop/${ID}` },
  { path: "/shop/1.map", status: 404, plain: true }, // the source-map guard still answers first
  { path: "/ads.txt", status: 404, plain: true }, // error_page stays out of the exact-match blocks
];

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();

function request(port, requestPath, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: requestPath, headers, agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode,
          location: res.headers.location,
          csp: res.headers["content-security-policy"],
          body,
        }),
      );
    });
    req.setTimeout(5000, () => req.destroy(new Error(`GET ${requestPath} timed out`)));
    req.on("error", reject);
    req.end();
  });
}

async function waitUntilServing(port, name) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      await request(port, "/", {});
      return;
    } catch {
      // not listening yet
    }
    if (docker("inspect", "-f", "{{.State.Running}}", name) !== "true") break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const logs = spawnSync("docker", ["logs", name], { encoding: "utf8" });
  throw new Error(`nginx did not start serving:\n${logs.stdout}${logs.stderr}`);
}

// A page nginx serves from `location /` or a block nested in it must carry the
// document CSP: a nested block with an add_header of its own would drop it.
function bodyLabel({ body, csp }) {
  const file = /^fixture:(.+)\n$/.exec(body);
  if (file) return file[1].endsWith(".html") && !csp ? `${file[1]} without CSP` : file[1];
  const error = /<title>(\d{3}) /.exec(body);
  return error ? `nginx ${error[1]} page` : "unknown body";
}

const summary = ({ status, location }, label) =>
  [status, location && `-> ${location}`, label].filter(Boolean).join(" ");

// Where a browser goes for a redirect (the WHATWG URL parser, which reads a backslash as a slash),
// whatever the case expected: a problem when that is not the app's own origin. Not an exact-match
// case, so a wrong expectation cannot wave a redirect through.
function originProblem({ status, location }) {
  if (status < 300 || status > 399 || location === undefined) return undefined;
  try {
    const { origin, href } = new URL(location, APP_ORIGIN);
    return origin === APP_ORIGIN ? undefined : `Location leaves ${APP_ORIGIN}: a browser goes to ${href}`;
  } catch {
    return `Location is not a URL a browser can resolve against ${APP_ORIGIN}: ${location}`;
  }
}

async function main() {
  const flag = process.argv.indexOf("--mode");
  const mode = flag === -1 ? "static" : process.argv[flag + 1];
  if (mode !== "static" && mode !== "single") throw new Error(`--mode takes static or single, not ${mode}`);

  try {
    docker("version", "--format", "{{.Server.Version}}");
  } catch {
    throw new Error("check:static-routes needs a reachable Docker daemon; `docker version` failed.");
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "static-routes-"));
  const name = `static-routes-check-${process.pid}`;
  const cleanup = () => {
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    fs.rmSync(work, { recursive: true, force: true });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      cleanup();
      process.exit(130);
    });
  }

  try {
    for (const file of FIXTURE) {
      const target = path.join(work, "html", file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `fixture:${file}\n`);
    }
    fs.mkdirSync(path.join(work, "templates"));
    fs.writeFileSync(
      path.join(work, "templates", "default.conf.template"),
      execFileSync(process.execPath, [path.join(scriptsDir, "render-nginx-conf.mjs"), "--mode", mode], {
        encoding: "utf8",
      }),
    );
    // docker cp keeps modes, and nginx's worker is not the user who made these files.
    execFileSync("chmod", ["-R", "a+rX", work]);

    // The image's own entrypoint renders the template, as in production. The hosts
    // nginx resolves at start-up point at loopback, so the check needs no network.
    docker(
      ...["create", "--name", name, "-p", "127.0.0.1::8080"],
      ...["--add-host", "us.i.posthog.com:127.0.0.1", "--add-host", "us-assets.i.posthog.com:127.0.0.1"],
      ...["-e", "PORT=8080", "-e", "FIREBASE_HELPER_HOST=localhost", "-e", "SHARE_API_HOST=localhost"],
      ...["-e", "NGINX_ENVSUBST_FILTER=^(PORT|FIREBASE_HELPER_HOST|SHARE_API_HOST)$", IMAGE],
    );
    docker("cp", `${path.join(work, "templates")}/.`, `${name}:/etc/nginx/templates`);
    docker("cp", `${path.join(work, "html")}/.`, `${name}:/usr/share/nginx/html`);
    docker("start", name);
    const port = Number(/:(\d+)$/m.exec(docker("port", name, "8080/tcp"))?.[1]);
    await waitUntilServing(port, name);

    const nginx = spawnSync("docker", ["exec", name, "nginx", "-v"], { encoding: "utf8" }).stderr.trim();
    console.log(`check-static-routes: ${mode} config, ${nginx} (${IMAGE})`);
    let failed = 0;
    for (const testCase of CASES) {
      const res = await request(port, testCase.path, testCase.accept ? { Accept: testCase.accept } : {});
      const expected = summary(testCase, testCase.file ?? (testCase.plain ? "nginx 404 page" : undefined));
      const actual = summary(res, testCase.file || testCase.plain ? bodyLabel(res) : undefined);
      const label = `GET ${testCase.path}${testCase.accept ? ` (Accept: ${testCase.accept})` : ""}`;
      const problems = [expected === actual ? undefined : `expected ${expected}, got ${actual}`, originProblem(res)];
      const ok = problems.every((problem) => problem === undefined);
      if (!ok) failed += 1;
      console.log(`${ok ? "PASS" : "FAIL"}  ${label}  ${ok ? actual : problems.filter(Boolean).join("; ")}`);
    }
    if (failed > 0) {
      const errors = spawnSync("docker", ["logs", name], { encoding: "utf8" }).stderr;
      console.log(`nginx error log:\n${errors.split("\n").filter((line) => line.includes("[error]")).join("\n")}`);
    }
    console.log(`${failed === 0 ? "PASS" : "FAIL"}: ${CASES.length - failed} of ${CASES.length} cases as expected (${mode} config).`);
    process.exitCode = failed === 0 ? 0 : 1;
  } finally {
    cleanup();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
