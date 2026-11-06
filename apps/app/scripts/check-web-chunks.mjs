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
 * `reactServerFunctions` is on, or when a web worker is imported
 * asynchronously. This check makes that fallback fail the export (and so the
 * web image) instead of shipping the single download again.
 *
 * Reads the export only. Output-dir aware, like finalize-web-routes.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_JS_DIR = "_expo/static/js/web";
const SCRIPT_SRC = /<script\b[^>]*\bsrc="([^"]+)"/g;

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

  const pages = fs
    .readdirSync(outputDir)
    .filter((name) => name.endsWith(".html"))
    .sort();
  for (const page of pages) {
    const sources = scriptSources(fs.readFileSync(path.join(outputDir, page), "utf8"));
    const common = sources.filter((src) => path.basename(src).startsWith("__common-"));
    if (common.length > 0) {
      throw new Error(
        `${page} loads ${common.join(", ")} first: the export used Expo's legacy chunking. ` +
          'Keep experiments.chunking.mode "granular" in app.config.js on expo >= 58.0.8.',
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

  return { pages: pages.length, sharedChunks: shared.length, shellScripts };
}

function resolveOutputDir(argv) {
  const flagIndex = argv.indexOf("--output-dir");
  const fromFlag = flagIndex === -1 ? undefined : argv[flagIndex + 1];
  return path.resolve(mobileRoot, fromFlag || "dist");
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const outputDir = resolveOutputDir(process.argv.slice(2));
  const result = checkWebChunks(outputDir);
  console.log(
    `check-web-chunks: ${result.sharedChunks} shared route chunks; index.html loads ${result.shellScripts.length} scripts first; none of ${result.pages} pages loads a __common chunk`,
  );
}
