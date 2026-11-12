/**
 * Post-`expo export` step for the static web export (#4020).
 *
 * export:web runs this instead of finalize-web-routes.mjs when
 * EXPO_WEB_OUTPUT is exactly "static"; app.config.js reads the same variable
 * to set `web.output`. Expo then renders an HTML file per route itself, so the
 * single-page stamping step would refuse (every route file already exists).
 *
 * Slice 0 of docs/superpowers/plans/2026-10-24-web-static-rendering.md: a stub
 * that only proves the export it was handed is static, so a switch that never
 * reached Expo (app.config.js, or an .env file that disagrees with the shell)
 * fails the build instead of shipping the single-page shell as "static".
 * Later slices add the private-route shell and the removal of group, dev and
 * template files (slice 3), and the per-page CSP hashes and the sitemap
 * (slice 4).
 *
 * Reads the export only. Output-dir aware, like finalize-web-routes.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The text of the inline script Expo's static export ends every rendered page
 * with (`<script id="_R_">…</script>`, React's bootstrap script). It tells the
 * client to hydrate the server HTML; the single-page shell never has it. A
 * page with loader data gets that data on the following lines of the same
 * script. Its sha256 is pinned in nginx.conf.template, and
 * web-static-output.test.ts checks this copy against the installed Expo.
 */
export const HYDRATE_FLAG = "globalThis.__EXPO_ROUTER_HYDRATE__=true;";

const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;

function hydrates(html) {
  return [...html.matchAll(INLINE_SCRIPT)].some(([, text]) => text.split("\n")[0] === HYDRATE_FLAG);
}

function htmlPages(dir, prefix = "") {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return htmlPages(path.join(dir, entry.name), relative);
      return entry.name.endsWith(".html") ? [relative] : [];
    })
    .sort();
}

export function finalizeStaticRoutes({ outputDir }) {
  const homePath = path.join(outputDir, "index.html");
  if (!fs.existsSync(homePath)) {
    throw new Error(
      `No exported home page at ${homePath}. finalize-static-routes must run after \`expo export --platform web\`.`,
    );
  }
  if (!hydrates(fs.readFileSync(homePath, "utf8"))) {
    throw new Error(
      `${homePath} has no hydrate flag (an inline script starting ${HYDRATE_FLAG}). Either Expo ` +
        "did not see EXPO_WEB_OUTPUT=static and wrote the single-page shell (check app.config.js, " +
        "and any .env file that sets EXPO_WEB_OUTPUT), or the installed Expo writes a different " +
        "flag (update HYDRATE_FLAG here and its sha256 pin in nginx.conf.template).",
    );
  }
  if (fs.existsSync(path.join(outputDir, "_sitemap.html"))) {
    throw new Error(
      "_sitemap.html is in the export: with EXPO_WEB_OUTPUT=static, app.config.js must give the " +
        'expo-router plugin { sitemap: false }, or the route list ships as a crawlable page.',
    );
  }
  return { pages: htmlPages(outputDir) };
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
    `finalize-static-routes: ${pages.length} HTML pages in ${outputDir}; the home page hydrates (static export, #4020)`,
  );
}
