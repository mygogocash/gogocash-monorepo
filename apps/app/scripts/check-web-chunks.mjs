/**
 * Post-`expo export` guard: the web export must be split per route (#4148).
 *
 * With Expo's legacy chunking every page first downloads one `__common-*.js`
 * file (1,294 KB with Brotli on production, 26 Oct 2026) before anything
 * shows. `experiments.chunking.mode: "granular"` in app.config.js replaces it
 * with `__shared-*.js` groups that each route loads only when it needs them.
 *
 * Expo falls back to legacy chunking without a warning: on a toolchain older
 * than expo 58.0.8, when `reactServerComponentRoutes` or
 * `reactServerFunctions` is on, or when code that runs in a web worker uses a
 * dynamic `import()`. This check makes that fallback fail the export (and so
 * the web image) instead of shipping the single download again.
 *
 * It also checks that the shell loads Expo's per-file chunk loader. Granular
 * chunking hands the loader a list of chunks per route; expo 58.0.7's loader
 * took one path only and requested the list as one comma-joined URL, which
 * 404s, and the page rendered blank.
 *
 * Reads the export only. Output-dir aware, like finalize-web-routes.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { htmlPages } from "./webStaticExport.mjs";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_JS_DIR = "_expo/static/js/web";
const SCRIPT_SRC = /<script\b[^>]*\bsrc="([^"]+)"/g;
// expo/src/async-require/buildAsyncRequire.ts (expo >= 58.0.8) keys the chunks
// that finished loading under this global; older loaders have no such key.
const PER_FILE_LOADER_KEY = "__expo_chunk_completion__";

function scriptSources(html) {
  return [...html.matchAll(SCRIPT_SRC)].map((match) => match[1]);
}

export function checkWebChunks(outputDir) {
  const shellPath = path.join(outputDir, "index.html");
  if (!fs.existsSync(shellPath)) {
    throw new Error(
      `No exported shell at ${shellPath}. check-web-chunks must run after \`expo export --platform web\`.`,
    );
  }

  // Every page, nested ones included: the static export (#4020) puts public
  // pages such as /legal and /category in folders (legal/index.html).
  const pages = htmlPages(outputDir);
  for (const page of pages) {
    const sources = scriptSources(fs.readFileSync(path.join(outputDir, page), "utf8"));
    const common = sources.filter((src) => path.basename(src).startsWith("__common-"));
    if (common.length > 0) {
      throw new Error(
        `${page} loads ${common.join(", ")} first: the export used Expo's legacy chunking. ` +
          "Expo falls back to it without a warning when one of these holds: " +
          '(1) app.config.js lacks experiments.chunking.mode "granular", or expo is older than 58.0.8; ' +
          "(2) experiments.reactServerComponentRoutes or experiments.reactServerFunctions is on; " +
          "(3) code that runs in a web worker uses a dynamic import(). Fix the one that applies.",
      );
    }
  }

  const jsDir = path.join(outputDir, WEB_JS_DIR);
  const chunks = fs.existsSync(jsDir)
    ? fs.readdirSync(jsDir).filter((name) => name.endsWith(".js"))
    : [];
  const shared = chunks.filter((name) => name.startsWith("__shared-"));
  if (shared.length === 0) {
    throw new Error(
      `${WEB_JS_DIR} has no __shared-*.js chunks: the export was not split per route (#4148).`,
    );
  }

  const shellScripts = scriptSources(fs.readFileSync(shellPath, "utf8")).filter((src) =>
    src.includes(`/${WEB_JS_DIR}/`),
  );
  for (const src of shellScripts) {
    if (!chunks.includes(path.basename(src))) {
      throw new Error(`index.html loads ${src}, which is not in ${WEB_JS_DIR}.`);
    }
  }

  const hasPerFileLoader = shellScripts.some((src) =>
    fs.readFileSync(path.join(jsDir, path.basename(src)), "utf8").includes(PER_FILE_LOADER_KEY),
  );
  if (!hasPerFileLoader) {
    throw new Error(
      `None of the scripts index.html loads (${shellScripts.join(", ") || "none"}) holds Expo's ` +
        `per-file chunk loader (no ${PER_FILE_LOADER_KEY}). An older loader requests a route's ` +
        "__shared chunks as one comma-joined URL, which 404s, and the page renders blank. " +
        "Keep every copy of expo at 58.0.8 or later in package-lock.json.",
    );
  }

  return { pages: pages.length, sharedChunks: shared.length, shellScripts };
}

function resolveOutputDir(argv) {
  const flagIndex = argv.indexOf("--output-dir");
  const fromFlag = flagIndex === -1 ? undefined : argv[flagIndex + 1];
  return path.resolve(mobileRoot, fromFlag || "dist");
}

/**
 * True when node runs this file, by whatever path. The old test compared
 * import.meta.url (a percent-encoded URL of the real path) with
 * `file://${process.argv[1]}` (the path as typed), so from a checkout path
 * with a space, a non-ASCII folder name, `%` or `#`, or through a symlink,
 * the check did nothing and exited 0 (#4148 review; same fix as #5307).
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
  const result = checkWebChunks(outputDir);
  console.log(
    `check-web-chunks: ${result.sharedChunks} shared route chunks; index.html loads ${result.shellScripts.length} scripts first, with Expo's per-file chunk loader; none of ${result.pages} pages loads a __common chunk`,
  );
}
