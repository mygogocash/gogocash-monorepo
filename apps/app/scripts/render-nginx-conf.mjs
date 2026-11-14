/**
 * nginx routing for the web export, by mode (#4020 slice 3, Part 1).
 *
 * `single` (what production serves today) keeps nginx.conf.template exactly as
 * it is. `static` (EXPO_WEB_OUTPUT=static) swaps nginx.static-routes.conf in for
 * the template's one single-page `try_files` line, so the CSP, the headers and
 * the proxies stay in one file and only the routing of `location /` differs.
 * No image calls this yet; a later slice wires it into the Dockerfiles.
 *
 * Same rule as app.config.js and export:web: only the exact word "static"
 * turns the static export on, so the config and the export never disagree.
 *
 *   node scripts/render-nginx-conf.mjs [--mode static|single]   (prints the config)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SINGLE_PAGE_TRY_FILES = /^[ \t]*try_files \$uri \$uri\/ \$uri\.html \/index\.html;[ \t]*$/gm;

/**
 * @param {string} template nginx.conf.template
 * @param {{ mode?: string, snippet?: string }} options snippet is read in static mode only
 * @returns {string}
 */
export function renderNginxConf(template, { mode, snippet = "" }) {
  if (mode !== "static") return template;
  const lines = [...template.matchAll(SINGLE_PAGE_TRY_FILES)];
  if (lines.length !== 1) {
    throw new Error(
      `nginx.conf.template: expected one "try_files $uri $uri/ $uri.html /index.html;" line, found ${lines.length}.`,
    );
  }
  const [line] = lines;
  // Slices, not String.replace: a replacement string reads `$&`, `$'` and `$$` as
  // patterns, and this text is nginx config, where `$` is everywhere.
  return (
    template.slice(0, line.index) +
    snippet.replace(/\n$/, "") +
    template.slice(line.index + line[0].length)
  );
}

/** True when node runs this file, by whatever path (same guard as finalize-static-routes.mjs). */
function isEntryPoint() {
  try {
    return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const flag = process.argv.indexOf("--mode");
  const mode = flag === -1 ? process.env.EXPO_WEB_OUTPUT : process.argv[flag + 1];
  process.stdout.write(
    renderNginxConf(fs.readFileSync(path.join(appRoot, "nginx.conf.template"), "utf8"), {
      mode,
      snippet:
        mode === "static"
          ? fs.readFileSync(path.join(appRoot, "nginx.static-routes.conf"), "utf8")
          : undefined,
    }),
  );
}
