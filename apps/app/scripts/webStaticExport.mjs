/**
 * Shared by the web export's post-export steps (#4020): which HTML pages an
 * export holds, the inline scripts a page carries, and the hydrate flag that
 * marks a page Expo's static export rendered. finalize-static-routes.mjs,
 * finalize-web-routes.mjs and check-web-chunks.mjs read the export through it.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * The first line of the inline script Expo's static export ends every
 * rendered page with (`<script id="_R_">…</script>`, React's bootstrap
 * script; a page with loader data gets the data on the following lines). It
 * tells the client to hydrate the server HTML; the single-page shell never has
 * it. nginx.conf.template pins its sha256, and web-static-output.test.ts
 * checks this copy against the installed Expo.
 */
export const HYDRATE_FLAG = "globalThis.__EXPO_ROUTER_HYDRATE__=true;";

const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;

/** The text of every inline `<script>` (one without a `src`) in `html`. */
export function inlineScripts(html) {
  return [...html.matchAll(INLINE_SCRIPT)].map((match) => match[1]);
}

/** True for a page Expo's static export rendered: it carries the hydrate flag. */
export function hydrates(html) {
  return inlineScripts(html).some((text) => text.split("\n")[0] === HYDRATE_FLAG);
}

/** The CSP source that allows an inline script with exactly this text. */
export function cspHash(text) {
  return `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
}

/**
 * Every `.html` file under `dir`, as sorted paths relative to it with `/`
 * separators. A static export nests pages (`legal/index.html`,
 * `category/index.html`); the single-page export keeps them all at the top.
 */
export function htmlPages(dir, prefix = "") {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return htmlPages(path.join(dir, entry.name), relative);
      return entry.name.endsWith(".html") ? [relative] : [];
    })
    .sort();
}
