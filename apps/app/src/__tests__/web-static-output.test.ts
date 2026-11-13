import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  EXPO_RESET_STYLE,
  JSON_LD_SCRIPT,
  LINE_AUTH_RETURN_SCRIPT,
} from "@mobile/web/indexHtmlInline";

import RootDocument from "../../app/+html";
import {
  finalizeStaticRoutes,
  STATIC_PUBLIC_ROUTES,
} from "../../scripts/finalize-static-routes.mjs";
import { finalizeWebRoutes } from "../../scripts/finalize-web-routes.mjs";
import { cspHash, HYDRATE_FLAG } from "../../scripts/webStaticExport.mjs";
import { installedExpoBootstrapScript } from "../test-support/expoStaticHtml";

/*
 * #4020 slice 0: EXPO_WEB_OUTPUT picks the web export. Unset (production
 * today), Expo writes one single-page shell from public/index.html; "static",
 * Expo Router renders an HTML file per route through app/+html.tsx. Two places
 * read the switch, app.config.js and export:web, so both run the same table.
 */
const SWITCH_VALUES: [label: string, value: string | undefined, isStatic: boolean][] = [
  ["unset", undefined, false],
  ["empty", "", false],
  ['"single"', "single", false],
  ['"STATIC" (only the exact word turns it on)', "STATIC", false],
  ['"static"', "static", true],
];

// expo-router/html loads React Navigation and react-native, which Node cannot.
// The mock starts with no server document; one test hands over attributes and
// nodes the way Expo's export (its streaming renderer) does.
const serverDocument = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("expo-router/html", () => ({
  useServerDocumentContext: () => serverDocument.current,
}));

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function switchEnv(value: string | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.EXPO_WEB_OUTPUT;
  delete env.WEB_EXPORT_DIR;
  delete env.WEB_EXPORT_SOURCE_MAPS;
  if (value !== undefined) env.EXPO_WEB_OUTPUT = value;
  return env;
}

type ResolvedConfig = {
  web: Record<string, unknown>;
  plugins: unknown[];
  extra?: { router?: Record<string, unknown> };
};

function resolvedConfig(value: string | undefined): ResolvedConfig {
  // Expo's own config loader, as `expo export` reads the config.
  const script = [
    'const { getConfig } = require("expo/config");',
    "const { exp } = getConfig(process.cwd(), { skipSDKVersionRequirement: true });",
    'process.stdout.write("\\n" + JSON.stringify(exp));',
  ].join("");
  const output = execFileSync(process.execPath, ["-e", script], {
    cwd: mobileRoot,
    encoding: "utf8",
    env: switchEnv(value),
    stdio: ["ignore", "pipe", "ignore"],
  });
  return JSON.parse(output.trim().split("\n").at(-1) ?? "{}") as ResolvedConfig;
}

function routerPlugin(config: ResolvedConfig): unknown {
  return config.plugins.find(
    (plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === "expo-router",
  );
}

describe("app.config.js > given EXPO_WEB_OUTPUT", () => {
  const configs = new Map<string, ResolvedConfig>();

  beforeAll(() => {
    for (const [label, value] of SWITCH_VALUES) {
      configs.set(label, resolvedConfig(value));
    }
  });

  it("then unset leaves the config as it was: no web.output key, the plain expo-router entry", () => {
    const config = configs.get("unset")!;
    // Any change here reaches the single-page bundle (Expo inlines the public
    // config), so production's export would no longer be byte-identical.
    expect(Object.hasOwn(config.web, "output")).toBe(false);
    expect(routerPlugin(config)).toBe("expo-router");
    expect(config.extra?.router ?? {}).not.toHaveProperty("sitemap");
  });

  it.each(SWITCH_VALUES.filter(([, , isStatic]) => !isStatic))(
    "then %s resolves the same config as unset",
    (label) => {
      expect(configs.get(label)).toEqual(configs.get("unset"));
    },
  );

  it('then "static" sets web.output and drops the sitemap route, and changes nothing else', () => {
    const config = configs.get('"static"')!;
    expect(config.web.output).toBe("static");
    // /_sitemap would otherwise export as a crawlable _sitemap.html.
    expect(routerPlugin(config)).toEqual(["expo-router", { sitemap: false }]);
    expect(config.extra?.router?.sitemap).toBe(false);

    const { output: _output, ...web } = config.web;
    const { sitemap: _sitemap, ...router } = config.extra?.router ?? {};
    expect({
      ...config,
      web,
      plugins: config.plugins.map((plugin) =>
        plugin === routerPlugin(config) ? "expo-router" : plugin,
      ),
      extra: { ...config.extra, router },
    }).toEqual(configs.get("unset"));
  });
});

describe("package.json > given export:web and EXPO_WEB_OUTPUT", () => {
  const script = (
    JSON.parse(fs.readFileSync(path.join(mobileRoot, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    }
  ).scripts["export:web"];
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  /**
   * Runs the real export:web string with stand-ins for npm, expo and the three
   * node scripts, each of which prints its name and arguments; `failing` exits
   * 1 after printing.
   */
  function runExportWeb(value: string | undefined, failing?: string) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "export-web-switch-"));
    roots.push(root);
    const bin = path.join(root, "bin");
    const scripts = path.join(root, "scripts");
    fs.mkdirSync(bin);
    fs.mkdirSync(scripts);
    for (const name of ["npm", "expo"]) {
      fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    }
    for (const name of [
      "finalize-web-routes.mjs",
      "finalize-static-routes.mjs",
      "check-web-chunks.mjs",
    ]) {
      fs.writeFileSync(
        path.join(scripts, name),
        `console.log(${JSON.stringify(name)}, process.argv.slice(2).join(" "));\n` +
          (name === failing ? "process.exit(1);\n" : ""),
      );
    }
    const env = switchEnv(value);
    env.PATH = [bin, path.dirname(process.execPath), env.PATH].join(path.delimiter);
    return spawnSync("sh", ["-c", script], { cwd: root, encoding: "utf8", env });
  }

  it.each(SWITCH_VALUES)(
    "then %s runs its post-export step, then the chunk check",
    (_label, value, isStatic) => {
      const result = runExportWeb(value);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim().split("\n")).toEqual([
        isStatic
          ? "finalize-static-routes.mjs --output-dir dist"
          : "finalize-web-routes.mjs --output-dir dist",
        "check-web-chunks.mjs --output-dir dist",
      ]);
    },
  );

  it.each([
    ["unset", undefined, "finalize-web-routes.mjs"],
    ['"static"', "static", "finalize-static-routes.mjs"],
  ])("then %s fails the export when its post-export step fails, before the chunk check", (_label, value, step) => {
    // The step's exit code must survive the `if ... fi`; `|| true` would hide it.
    const result = runExportWeb(value, step);
    expect(result.status).not.toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([`${step} --output-dir dist`]);
  });
});

/**
 * A page as Expo's static export writes it (@expo/cli 58.1.19): app/+html.tsx
 * rendered around the route, with the server document's script tag and React's
 * bootstrap script carrying the installed Expo's hydrate flag. Built from the
 * same code the export runs, so the fixtures below follow it when it changes.
 */
function renderedPage(): string {
  serverDocument.current = {
    bodyNodes: createElement("script", { defer: true, src: "/_expo/static/js/web/entry-1.js" }),
  };
  try {
    const html = renderToString(
      createElement(
        RootDocument,
        null,
        createElement("div", { id: "root" }, createElement("p", null, "GoGoCash")),
      ),
    );
    return `<!DOCTYPE html>${html.replace(
      "</body>",
      `<script id="_R_">${installedExpoBootstrapScript()}</script></body>`,
    )}`;
  } finally {
    serverDocument.current = {};
  }
}

const exportRoots: string[] = [];

afterEach(() => {
  for (const root of exportRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function exportDir(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "static-export-"));
  exportRoots.push(root);
  for (const [name, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), contents);
  }
  return root;
}

/**
 * The files of a static export like the real one: a rendered page per public
 * route (folders for /category and /legal, as Expo writes them), the not-found
 * page, public/'s device frame copied as is, and a chunk.
 */
function staticExportFiles(): Record<string, string> {
  const page = renderedPage();
  const files: Record<string, string> = {
    "+not-found.html": page,
    "device-frame.html": fs.readFileSync(path.join(mobileRoot, "public", "device-frame.html"), "utf8"),
    "_expo/static/js/web/entry-1.js": "",
  };
  for (const route of STATIC_PUBLIC_ROUTES) {
    const file =
      route === "/"
        ? "index.html"
        : ["/category", "/legal"].includes(route)
          ? `${route.slice(1)}/index.html`
          : `${route.slice(1)}.html`;
    files[file] = page;
  }
  return files;
}

describe("app/+html.tsx > given the static export renders it", () => {
  afterEach(() => {
    serverDocument.current = {};
  });

  function render(): string {
    return renderToString(
      createElement(RootDocument, null, createElement("div", { id: "root" })),
    );
  }

  it("then the page is Thai, carries the site-wide head and runs the LINE bootstrap before #root", () => {
    const html = render();
    const head = html.slice(html.indexOf("<head>"), html.indexOf("</head>"));
    const body = html.slice(html.indexOf("<body"));

    expect(html.startsWith('<html lang="th">')).toBe(true);
    expect(head).toContain(`<script type="application/ld+json">${JSON_LD_SCRIPT}</script>`);
    expect(head).toContain(`<style id="expo-reset">${EXPO_RESET_STYLE}</style>`);
    expect(head).toContain(
      '<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no"/>',
    );
    expect(head).toContain('<link rel="manifest" href="/site.webmanifest"/>');
    expect(head).toContain('<meta name="google-adsense-account" content="ca-pub-5764948750549562"/>');

    const lineBootstrap = body.indexOf(`<script>${LINE_AUTH_RETURN_SCRIPT}</script>`);
    expect(lineBootstrap).toBeGreaterThan(-1);
    expect(lineBootstrap).toBeLessThan(body.indexOf('<div id="root">'));
  });

  it("then it hard-codes no title, description or canonical, which belong to each route", () => {
    // public/index.html's home-page tags on every route are what made most of
    // gogocash.co claim the home page's title and canonical.
    const html = render();
    expect(html).not.toContain("<title");
    expect(html).not.toContain('name="description"');
    expect(html).not.toContain('rel="canonical"');
  });

  it("then it renders the server document's attributes and nodes, which carry the export's styles and script tags", () => {
    serverDocument.current = {
      htmlAttributes: { dir: "ltr" },
      bodyAttributes: { className: "server-body" },
      headNodes: createElement("meta", { name: "server-head-node" }),
      bodyNodes: createElement("template", { id: "server-body-node" }),
    };
    const html = render();
    const head = html.slice(0, html.indexOf("</head>"));
    const afterRoot = html.slice(html.indexOf('<div id="root">'));

    expect(html.startsWith('<html lang="th" dir="ltr">')).toBe(true);
    expect(html).toContain('<body class="server-body">');
    // Inside the head and after #root respectively: a node that is missing must
    // fail, which an indexOf comparison against -1 does not.
    expect(head).toContain('<meta name="server-head-node"/>');
    expect(html).toContain('<div id="root">');
    expect(afterRoot).toContain('<template id="server-body-node">');
  });
});

describe("finalize-static-routes > given an export", () => {
  const singlePageShell =
    '<!DOCTYPE html><html lang="th"><head></head><body><div id="root"></div><script src="/_expo/static/js/web/entry-1.js" defer></script></body></html>';
  const jsonLd = `<script type="application/ld+json">${JSON_LD_SCRIPT}</script>`;
  const unpinned = "<script>window.drift = 1;</script>";

  it("then it looks for the hydrate flag exactly as the installed Expo writes it", () => {
    expect(HYDRATE_FLAG).toBe(installedExpoBootstrapScript());
  });

  it("then an export like the real one passes and lists its pages, the device frame copy included", () => {
    const files = staticExportFiles();
    const outputDir = exportDir(files);
    expect(finalizeStaticRoutes({ outputDir })).toEqual({
      pages: Object.keys(files)
        .filter((name) => name.endsWith(".html"))
        .sort(),
    });
  });

  it("then a public route without a page fails, naming the route", () => {
    const files = staticExportFiles();
    delete files["faqs.html"];
    expect(() => finalizeStaticRoutes({ outputDir: exportDir(files) })).toThrow(
      "/faqs has no page (faqs.html or faqs/index.html)",
    );
  });

  it('then a rendered page that is not <html lang="th"> fails', () => {
    const files = staticExportFiles();
    files["shops.html"] = files["shops.html"].replace('<html lang="th">', '<html lang="en">');
    expect(() => finalizeStaticRoutes({ outputDir: exportDir(files) })).toThrow(
      'shops.html is not <html lang="th">',
    );
  });

  it("then a rendered page without public/index.html's JSON-LD fails", () => {
    const files = staticExportFiles();
    expect(files["legal/index.html"]).toContain(jsonLd);
    files["legal/index.html"] = files["legal/index.html"].replace(jsonLd, "");
    expect(() => finalizeStaticRoutes({ outputDir: exportDir(files) })).toThrow(
      `legal/index.html lacks public/index.html's inline script ${cspHash(JSON_LD_SCRIPT)}`,
    );
  });

  it("then an inline script without a pin in nginx.conf.template fails, naming its hash", () => {
    const files = staticExportFiles();
    files["faqs.html"] = files["faqs.html"].replace("</body>", `${unpinned}</body>`);
    expect(() => finalizeStaticRoutes({ outputDir: exportDir(files) })).toThrow(
      `faqs.html carries an inline script ${cspHash("window.drift = 1;")} that nginx.conf.template does not pin in location /`,
    );
  });

  it("then a page whose bootstrap script also carries loader data fails until its hash is pinned (slice 4)", () => {
    // Expo puts loader data into the same script as the flag, so the script's
    // hash differs per page. It still reads as a static page.
    const files = staticExportFiles();
    const withLoaderData = `${HYDRATE_FLAG}\nglobalThis.__EXPO_ROUTER_LOADER_DATA__ = JSON.parse("{}");`;
    files["shops.html"] = files["shops.html"].replace(`${HYDRATE_FLAG}</script>`, `${withLoaderData}</script>`);
    expect(() => finalizeStaticRoutes({ outputDir: exportDir(files) })).toThrow(
      `shops.html carries an inline script ${cspHash(withLoaderData)} that nginx.conf.template does not pin`,
    );
  });

  it("then it lists every problem at once", () => {
    const files = staticExportFiles();
    for (const name of ["faqs.html", "how-it-works.html", "coupons.html"]) delete files[name];
    files["shops.html"] = files["shops.html"]
      .replace('<html lang="th">', '<html lang="en">')
      .replace(jsonLd, "")
      .replace("</body>", `${unpinned}</body>`);
    let message = "";
    try {
      finalizeStaticRoutes({ outputDir: exportDir(files) });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message.split("\n").filter((line) => line.startsWith("  - "))).toHaveLength(6);
  });

  it("then the single-page shell fails: the switch did not reach Expo", () => {
    const outputDir = exportDir({ "index.html": singlePageShell });
    expect(() => finalizeStaticRoutes({ outputDir })).toThrow(/no hydrate flag/);
    expect(() => finalizeStaticRoutes({ outputDir })).toThrow(/app\.config\.js/);
  });

  it("then a sitemap page fails the export", () => {
    const files = { ...staticExportFiles(), "_sitemap.html": renderedPage() };
    expect(() => finalizeStaticRoutes({ outputDir: exportDir(files) })).toThrow(/_sitemap\.html/);
  });

  it("then a missing home page fails before anything else", () => {
    const outputDir = exportDir({ "faqs.html": renderedPage() });
    expect(() => finalizeStaticRoutes({ outputDir })).toThrow(/must run after/);
  });

  it("then export:web's command line runs it from a folder name with a space, Thai and #", () => {
    // Same run guard as finalize-web-routes.mjs and check-web-chunks.mjs: a
    // URL-versus-path comparison skipped the step on such paths (#4148 review).
    // The copy keeps the app's layout: scripts/, public/ and the nginx template.
    const app = path.join(exportDir({}), "my apps #1 ไทย");
    fs.mkdirSync(path.join(app, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(app, "public"));
    for (const name of ["finalize-static-routes.mjs", "webStaticExport.mjs", "webPublicContent.mjs"]) {
      fs.copyFileSync(path.join(mobileRoot, "scripts", name), path.join(app, "scripts", name));
    }
    for (const name of ["public/index.html", "public/device-frame.html", "nginx.conf.template"]) {
      fs.copyFileSync(path.join(mobileRoot, name), path.join(app, name));
    }
    const script = path.join(app, "scripts", "finalize-static-routes.mjs");

    const files = staticExportFiles();
    const pageCount = Object.keys(files).filter((name) => name.endsWith(".html")).length;
    const passed = spawnSync(process.execPath, [script, "--output-dir", exportDir(files)], {
      encoding: "utf8",
    });
    expect(passed.status, passed.stderr).toBe(0);
    expect(passed.stdout).toMatch(
      new RegExp(
        `^finalize-static-routes: ${pageCount} HTML pages in .*; all ${STATIC_PUBLIC_ROUTES.length} public routes have a page`,
        "m",
      ),
    );

    const single = exportDir({ "index.html": singlePageShell });
    const failed = spawnSync(process.execPath, [script, "--output-dir", single], {
      encoding: "utf8",
    });
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toMatch(/no hydrate flag/);
  });
});

describe("finalize-web-routes > given a static export (EXPO_WEB_OUTPUT=static only in a .env file)", () => {
  it("then it fails on the hydrate flag and names the .env cause, before reading the document's shape", () => {
    // Expo reads apps/app/.env* files; export:web's shell does not, so it runs
    // the single-page step on a static export. Before #4020's round 1 fix this
    // failed on a missing canonical link instead.
    const outputDir = exportDir({ "index.html": renderedPage() });
    const run = () => finalizeWebRoutes({ outputDir, siteUrl: "https://gogocash.co" });
    expect(run).toThrow(/is a page of a static export/);
    expect(run).toThrow(/EXPO_WEB_OUTPUT=static in one of them/);
    expect(run).toThrow(/not in a \.env file/);
  });
});
