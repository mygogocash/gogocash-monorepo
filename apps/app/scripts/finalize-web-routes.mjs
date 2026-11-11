/**
 * Post-`expo export` step: stamp one crawlable HTML shell per public route.
 *
 * MUST run AFTER the export, not before. `public/index.html` has no bundle
 * <script> tags — Expo injects those while copying it to the output dir — so a
 * route file built from public/ would have a correct <head> and a blank body.
 *
 * Reads the exported index.html, writes `<route>.html` beside it for every
 * non-root entry in PUBLIC_PAGE_METADATA. In index.html itself it stamps only
 * the URL tags and the link-preview clip (see the root branch below).
 * See webRouteHtml.mjs for why `$uri.html` is the hook that makes nginx serve
 * these. Output-dir aware: `npm run test:full` exports to a temp directory.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LINK_PREVIEW_VIDEO, PUBLIC_PAGE_METADATA } from "./webPublicContent.mjs";
import {
  buildRouteHtml,
  routeHtmlFilename,
  stampLinkPreviewVideo,
  stampRouteUrls,
} from "./webRouteHtml.mjs";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolveOutputDir(argv) {
  const flagIndex = argv.indexOf("--output-dir");
  const fromFlag = flagIndex === -1 ? undefined : argv[flagIndex + 1];
  return path.resolve(mobileRoot, fromFlag || "dist");
}

export function finalizeWebRoutes({
  outputDir,
  siteUrl,
  metadata = PUBLIC_PAGE_METADATA,
}) {
  const shellPath = path.join(outputDir, "index.html");
  if (!fs.existsSync(shellPath)) {
    throw new Error(
      `No exported shell at ${shellPath}. finalize-web-routes must run after \`expo export --platform web\`.`,
    );
  }
  const shellHtml = fs.readFileSync(shellPath, "utf8");
  const written = [];
  for (const [webPath, page] of Object.entries(metadata)) {
    if (webPath === "/") {
      // The shell hardcodes the production apex in its canonical, og:url and
      // hreflang, so a preview or staging export shipped a homepage claiming to
      // BE https://gogocash.co/. Restamping those three from siteUrl is a no-op
      // for the production build (siteUrl IS the apex there) and keeps every
      // other environment honest.
      //
      // URLs only: the homepage's own <title> and <meta name="description"> are
      // authored in public/index.html and the description is BILINGUAL, with a
      // Thai half that PUBLIC_PAGE_METADATA["/"] deliberately does not carry
      // (that entry pins the English OG copy). Running the full copy rewrite
      // here would delete the Thai from our highest-value indexed page.
      //
      // The og:video clip goes on this file alone. nginx also answers the
      // invite links members share (`/?ref=<code>`) and every route without a
      // shell of its own (`/referral`) with index.html, while the sitemap
      // routes below are built from the unstamped shellHtml and keep the
      // still card.
      fs.writeFileSync(
        shellPath,
        stampLinkPreviewVideo(
          stampRouteUrls(shellHtml, siteUrl, webPath),
          LINK_PREVIEW_VIDEO,
        ),
      );
      written.push("index.html");
      continue;
    }
    const filename = routeHtmlFilename(webPath);
    const target = path.join(outputDir, filename);
    // A route whose name collides with a real exported asset would replace it.
    if (fs.existsSync(target)) {
      throw new Error(
        `${filename} already exists in the export — refusing to overwrite an emitted asset.`,
      );
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buildRouteHtml(shellHtml, siteUrl, webPath, page));
    written.push(filename);
  }
  return written;
}

/**
 * True when node runs this file, by whatever path. The old test compared
 * import.meta.url (a percent-encoded URL of the real path) with
 * `file://${process.argv[1]}` (the path as typed), so from a checkout path
 * with a space, a non-ASCII folder name, `%` or `#`, or through a symlink,
 * export:web wrote no route shells and went on with exit 0 (#4148 review;
 * same fix as #5307).
 */
function isEntryPoint() {
  try {
    return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

// Mirrors generate-web-metadata.mjs: the apex is the canonical crawl host and
// staging/preview override with EXPO_PUBLIC_FRONTEND_URL.
if (isEntryPoint()) {
  const siteUrl = process.env.EXPO_PUBLIC_FRONTEND_URL || "https://gogocash.co";
  const outputDir = resolveOutputDir(process.argv.slice(2));
  const written = finalizeWebRoutes({ outputDir, siteUrl });
  console.log(
    `finalize-web-routes: wrote ${written.length} route shells to ${outputDir} (${written.join(", ")})`,
  );
}
