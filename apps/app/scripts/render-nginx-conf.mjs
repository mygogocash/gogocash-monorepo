/**
 * nginx routing for the web export, by mode (#4020 slice 3, Part 1).
 *
 * `single` (what production serves today) keeps nginx.conf.template exactly as
 * it is. `static` (EXPO_WEB_OUTPUT=static) swaps nginx.static-routes.conf in for
 * the template's one single-page `try_files` line, so the CSP, the headers and
 * the proxies stay in one file and only the routing of `location /` differs.
 * No image calls this yet; a later slice wires it into the Dockerfiles.
 *
 * With no --mode, EXPO_WEB_OUTPUT decides, by the same rule as app.config.js and
 * export:web: only the exact word "static" turns the static export on, so the
 * config and the export never disagree.
 *
 * A --mode flag is stricter. The output is a config on stdout with nothing on it
 * to say which mode made it, so a bare --mode or any value but static or single
 * exits 1 with a message instead of printing the single-page template for a typo.
 * Static mode, chosen either way, also exits 1 on a missing or empty snippet
 * rather than print a config with no routing.
 *
 *   node scripts/render-nginx-conf.mjs [--mode static|single | --mode=static|single]   (prints the config)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SINGLE_PAGE_TRY_FILES = /^[ \t]*try_files \$uri \$uri\/ \$uri\.html \/index\.html;[ \t]*$/gm;

const MODES = ["static", "single"];

/**
 * @param {string} template nginx.conf.template
 * @param {{ mode?: string, snippet?: string }} options snippet is required in static mode and read in no other
 * @returns {string}
 */
export function renderNginxConf(template, { mode, snippet }) {
  if (mode !== "static") return template;
  // Without a snippet the swap would take out the single-page line and put nothing back: a
  // `location /` with no try_files, which serves a static export wrongly and fails no build.
  if (typeof snippet !== "string" || snippet.trim() === "") {
    throw new Error("nginx.static-routes.conf: static mode needs the routing snippet, and it is missing or empty.");
  }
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

/**
 * The mode a command line asks for, as `--mode static` or `--mode=static` (and single), or
 * undefined when there is no --mode. Every --mode is checked, so a typo after a good one still
 * throws, and the last one applies.
 * @param {string[]} args the command line after the script's own name
 * @returns {string | undefined}
 */
function modeFromArgs(args) {
  let mode;
  for (let i = 0; i < args.length; i += 1) {
    const inline = args[i].startsWith("--mode=");
    if (args[i] !== "--mode" && !inline) continue;
    const value = inline ? args[i].slice("--mode=".length) : args[i + 1];
    if (value === undefined) throw new Error(`--mode needs a value: ${MODES.join(" or ")}.`);
    if (!MODES.includes(value)) throw new Error(`--mode takes ${MODES.join(" or ")}, not ${JSON.stringify(value)}.`);
    mode = value;
  }
  return mode;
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
  try {
    const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const mode = modeFromArgs(process.argv.slice(2)) ?? process.env.EXPO_WEB_OUTPUT;
    process.stdout.write(
      renderNginxConf(fs.readFileSync(path.join(appRoot, "nginx.conf.template"), "utf8"), {
        mode,
        snippet:
          mode === "static"
            ? fs.readFileSync(path.join(appRoot, "nginx.static-routes.conf"), "utf8")
            : undefined,
      }),
    );
  } catch (error) {
    // Nothing is on stdout yet: the write is the last step, after the render has succeeded.
    console.error(`render-nginx-conf: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
