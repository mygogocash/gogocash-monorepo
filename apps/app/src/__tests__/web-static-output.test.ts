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
import { finalizeStaticRoutes, HYDRATE_FLAG } from "../../scripts/finalize-static-routes.mjs";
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
   * node scripts, each of which prints its name and arguments.
   */
  function runExportWeb(value: string | undefined) {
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
        `console.log(${JSON.stringify(name)}, process.argv.slice(2).join(" "));\n`,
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
});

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

    expect(html.startsWith('<html lang="th" dir="ltr">')).toBe(true);
    expect(html).toContain('<body class="server-body">');
    expect(html.indexOf('<meta name="server-head-node"/>')).toBeLessThan(html.indexOf("</head>"));
    expect(html.indexOf('<template id="server-body-node">')).toBeGreaterThan(
      html.indexOf('<div id="root">'),
    );
  });
});

describe("finalize-static-routes > given an export", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  });

  function exportDir(files: Record<string, string>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "static-export-"));
    roots.push(root);
    for (const [name, contents] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), contents);
    }
    return root;
  }

  // The shape @expo/cli 58.1.19 writes: React's bootstrap script ends the body.
  const staticPage = `<!DOCTYPE html><html lang="th"><head></head><body><div id="root"><p>GoGoCash</p></div><script defer="" src="/_expo/static/js/web/entry-1.js"></script><script id="_R_">${HYDRATE_FLAG}</script></body></html>`;
  const singlePageShell =
    '<!DOCTYPE html><html lang="th"><head></head><body><div id="root"></div><script src="/_expo/static/js/web/entry-1.js" defer></script></body></html>';

  it("then it looks for the hydrate flag exactly as the installed Expo writes it", () => {
    expect(HYDRATE_FLAG).toBe(installedExpoBootstrapScript());
  });

  it("then a static export passes and lists its HTML pages", () => {
    const outputDir = exportDir({
      "index.html": staticPage,
      "faqs.html": staticPage,
      "legal/index.html": staticPage,
      "_expo/static/js/web/entry-1.js": "",
    });
    expect(finalizeStaticRoutes({ outputDir })).toEqual({
      pages: ["faqs.html", "index.html", "legal/index.html"],
    });
  });

  it("then a home page whose bootstrap script also carries loader data still counts as static", () => {
    const withLoaderData = staticPage.replace(
      `${HYDRATE_FLAG}</script>`,
      `${HYDRATE_FLAG}\nglobalThis.__EXPO_ROUTER_LOADER_DATA__ = JSON.parse("{}");</script>`,
    );
    const outputDir = exportDir({ "index.html": withLoaderData });
    expect(finalizeStaticRoutes({ outputDir })).toEqual({ pages: ["index.html"] });
  });

  it("then the single-page shell fails: the switch did not reach Expo", () => {
    const outputDir = exportDir({ "index.html": singlePageShell });
    expect(() => finalizeStaticRoutes({ outputDir })).toThrow(/no hydrate flag/);
    expect(() => finalizeStaticRoutes({ outputDir })).toThrow(/EXPO_WEB_OUTPUT/);
  });

  it("then a sitemap page fails the export", () => {
    const outputDir = exportDir({ "index.html": staticPage, "_sitemap.html": staticPage });
    expect(() => finalizeStaticRoutes({ outputDir })).toThrow(/_sitemap\.html/);
  });

  it("then a missing home page fails before anything else", () => {
    const outputDir = exportDir({ "faqs.html": staticPage });
    expect(() => finalizeStaticRoutes({ outputDir })).toThrow(/must run after/);
  });

  it("then export:web's command line runs it from a folder name with a space, Thai and #", () => {
    // Same run guard as finalize-web-routes.mjs and check-web-chunks.mjs: a
    // URL-versus-path comparison skipped the step on such paths (#4148 review).
    const scripts = exportDir({});
    const folder = path.join(scripts, "my apps #1 ไทย");
    fs.mkdirSync(folder);
    const script = path.join(folder, "finalize-static-routes.mjs");
    fs.copyFileSync(path.join(mobileRoot, "scripts", "finalize-static-routes.mjs"), script);

    const good = exportDir({ "index.html": staticPage, "faqs.html": staticPage });
    const passed = spawnSync(process.execPath, [script, "--output-dir", good], {
      encoding: "utf8",
    });
    expect(passed.status).toBe(0);
    expect(passed.stdout).toMatch(/^finalize-static-routes: 2 HTML pages in /m);

    const single = exportDir({ "index.html": singlePageShell });
    const failed = spawnSync(process.execPath, [script, "--output-dir", single], {
      encoding: "utf8",
    });
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toMatch(/no hydrate flag/);
  });
});
