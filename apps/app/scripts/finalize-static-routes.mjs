/**
 * Post-`expo export` step for the static web export (#4020).
 *
 * export:web runs this instead of finalize-web-routes.mjs when
 * EXPO_WEB_OUTPUT is exactly "static" in the shell; app.config.js reads the
 * same variable to set `web.output`. Expo then renders an HTML file per route
 * itself, so the single-page stamping step has nothing to do.
 *
 * Slice 0 of docs/superpowers/plans/2026-10-24-web-static-rendering.md: it
 * changes nothing in the export and fails the build when the export is not
 * ready to serve:
 * - the home page has no hydrate flag, so Expo wrote the single-page shell (a
 *   switch that never reached Expo, such as app.config.js no longer reading
 *   it) or the installed Expo writes a different flag;
 * - `_sitemap.html` is in it (the expo-router plugin lost `sitemap: false`);
 * - a public route has no page;
 * - a page Expo rendered is not `<html lang="th">`, lacks one of
 *   public/index.html's inline scripts byte for byte, or carries an inline
 *   script whose sha256 nginx.conf.template does not pin in `location /`.
 * Later slices add the private-route shell and the removal of group, dev and
 * template files (slice 3), and the per-page CSP hashes for loader data and
 * the sitemap (slice 4).
 *
 * Reads the export, public/index.html and nginx.conf.template only.
 * Output-dir aware, like finalize-web-routes.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { XML_SITEMAP_PATHS } from "./webPublicContent.mjs";
import { cspHash, htmlPages, hydrates, HYDRATE_FLAG, inlineScripts } from "./webStaticExport.mjs";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The public routes a static export must render: the sitemap's paths plus
 * the plan's other public pages without route parameters. Slice 2 replaces
 * this with the final public route list; routes with parameters
 * (`/shop/<id>`, `/category/<slug>`, `/legal/<slug>`) get pages in slice 4.
 */
export const STATIC_PUBLIC_ROUTES = Object.freeze([
  ...new Set([...XML_SITEMAP_PATHS, "/how-it-works", "/faqs", "/coupons"]),
]);

/** `location /` of nginx.conf.template, brace-matched like web-csp.test.ts. */
function documentLocation(template) {
  const opener = /^[ \t]*location\s+\/\s*\{/m.exec(template);
  if (!opener) throw new Error("nginx.conf.template has no `location / {` block.");
  const start = opener.index + opener[0].length;
  let depth = 1;
  let cursor = start;
  while (cursor < template.length && depth > 0) {
    if (template[cursor] === "{") depth += 1;
    else if (template[cursor] === "}") depth -= 1;
    cursor += 1;
  }
  return template.slice(start, cursor - 1);
}

/** The sha256 sources in the script-src every page is served under. */
export function pinnedScriptHashes(template) {
  const policies = [
    ...documentLocation(template).matchAll(
      /add_header\s+Content-Security-Policy\s+"([^"]+)"\s+always\s*;/g,
    ),
  ].map((match) => match[1]);
  if (policies.length !== 1) {
    throw new Error(
      `nginx.conf.template: expected one Content-Security-Policy in location /, found ${policies.length}.`,
    );
  }
  const scriptSrc = policies[0]
    .split(";")
    .map((directive) => directive.trim().split(/\s+/))
    .find(([name]) => name === "script-src");
  if (!scriptSrc) throw new Error("nginx.conf.template: location / has no script-src.");
  return new Set(scriptSrc.slice(1).filter((source) => source.startsWith("'sha256-")));
}

function routePage(outputDir, route) {
  if (route === "/") return "index.html";
  const base = route.slice(1);
  return [`${base}.html`, `${base}/index.html`].find((file) =>
    fs.existsSync(path.join(outputDir, file)),
  );
}

export function finalizeStaticRoutes({ outputDir, appRoot = mobileRoot }) {
  const homePath = path.join(outputDir, "index.html");
  if (!fs.existsSync(homePath)) {
    throw new Error(
      `No exported home page at ${homePath}. finalize-static-routes must run after \`expo export --platform web\`.`,
    );
  }
  if (!hydrates(fs.readFileSync(homePath, "utf8"))) {
    throw new Error(
      `${homePath} has no hydrate flag (an inline script starting ${HYDRATE_FLAG}). Either Expo ` +
        "did not render a static export although EXPO_WEB_OUTPUT is \"static\" in this shell (check " +
        "that app.config.js still reads it), or the installed Expo writes a different flag (update " +
        "HYDRATE_FLAG in webStaticExport.mjs and its sha256 pin in nginx.conf.template).",
    );
  }
  if (fs.existsSync(path.join(outputDir, "_sitemap.html"))) {
    throw new Error(
      "_sitemap.html is in the export: with EXPO_WEB_OUTPUT=static, app.config.js must give the " +
        "expo-router plugin { sitemap: false }, or the route list ships as a crawlable page.",
    );
  }

  const pages = htmlPages(outputDir);
  const problems = [];
  for (const route of STATIC_PUBLIC_ROUTES) {
    if (!routePage(outputDir, route)) {
      const base = route.slice(1);
      problems.push(`${route} has no page (${base}.html or ${base}/index.html)`);
    }
  }

  // public/ is copied into the export as is; its other HTML files (the device
  // frame preview) are not pages Expo rendered. index.html is replaced by the
  // rendered home page.
  const publicDir = path.join(appRoot, "public");
  const publicCopies = new Set(htmlPages(publicDir).filter((file) => file !== "index.html"));
  const documentScripts = inlineScripts(fs.readFileSync(path.join(publicDir, "index.html"), "utf8"));
  const pinned = pinnedScriptHashes(fs.readFileSync(path.join(appRoot, "nginx.conf.template"), "utf8"));

  for (const page of pages.filter((file) => !publicCopies.has(file))) {
    const html = fs.readFileSync(path.join(outputDir, page), "utf8");
    if (!/<html\b[^>]*\blang="th"/.test(html)) problems.push(`${page} is not <html lang="th">`);
    const scripts = inlineScripts(html);
    for (const script of documentScripts) {
      if (!scripts.includes(script)) {
        problems.push(`${page} lacks public/index.html's inline script ${cspHash(script)}`);
      }
    }
    for (const script of scripts) {
      if (!pinned.has(cspHash(script))) {
        problems.push(
          `${page} carries an inline script ${cspHash(script)} that nginx.conf.template does not pin in location /`,
        );
      }
    }
  }

  if (problems.length > 0) {
    throw new Error(
      `The static export in ${outputDir} is not ready to serve:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`,
    );
  }
  return { pages };
}

function resolveOutputDir(argv) {
  const flagIndex = argv.indexOf("--output-dir");
  const fromFlag = flagIndex === -1 ? undefined : argv[flagIndex + 1];
  return path.resolve(mobileRoot, fromFlag || "dist");
}

/**
 * True when node runs this file, by whatever path: real paths, not a
 * percent-encoded URL against the typed path, which skipped the step from a
 * checkout path with a space, a non-ASCII name, `%` or `#`, or a symlink
 * (#4148 review; same guard as finalize-web-routes.mjs).
 */
function isEntryPoint() {
  try {
    return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  const outputDir = resolveOutputDir(process.argv.slice(2));
  const { pages } = finalizeStaticRoutes({ outputDir });
  console.log(
    `finalize-static-routes: ${pages.length} HTML pages in ${outputDir}; all ${STATIC_PUBLIC_ROUTES.length} public routes have a page, and every rendered page is lang="th" with its inline scripts pinned (static export, #4020)`,
  );
}
