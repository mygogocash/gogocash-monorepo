/**
 * Post-`expo export` step: stamp one crawlable HTML shell per public route.
 *
 * MUST run AFTER the export, not before. `public/index.html` has no bundle
 * <script> tags — Expo injects those while copying it to the output dir — so a
 * route file built from public/ would have a correct <head> and a blank body.
 *
 * Reads the exported index.html, writes `<route>.html` beside it for every
 * non-root entry in PUBLIC_PAGE_METADATA, and leaves index.html untouched.
 * See webRouteHtml.mjs for why `$uri.html` is the hook that makes nginx serve
 * these. Output-dir aware: `npm run test:full` exports to a temp directory.
 *
 * Also writes /.well-known/assetlinks.json from the committed per-environment
 * file in well-known/ (see writeAssetLinks). nginx serves the same file to
 * every host an image answers for, so the build is the only place to choose.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PUBLIC_PAGE_METADATA } from "./webPublicContent.mjs";
import {
  HOSTED_BUILD_ENV_NAME,
  resolveAssetLinksEnvironment,
} from "./webExportEnvGuard.mjs";
import {
  buildRouteHtml,
  routeHtmlFilename,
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
      fs.writeFileSync(shellPath, stampRouteUrls(shellHtml, siteUrl, webPath));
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

const ASSETLINKS_SOURCE_DIR = path.join(mobileRoot, "well-known");
const ASSETLINKS_SOURCE_FILES = {
  production: "assetlinks.production.json",
  staging: "assetlinks.staging.json",
};

/**
 * Write <outputDir>/.well-known/assetlinks.json for this build's environment
 * (#2994). production trusts only the Play App Signing key; staging also
 * trusts the Play upload key that signs internal APKs (dappstore-devnet).
 *
 * The choice comes from the RAW EXPO_PUBLIC_APP_ENV and EXPO_PUBLIC_FRONTEND_URL,
 * and both must agree (resolveAssetLinksEnvironment). The siteUrl fallback in
 * the CLI below is deliberately not used here: an unset FRONTEND_URL must not
 * count as evidence of a production build. The file is copied as bytes, never
 * re-serialized, so production stays byte-identical to the committed file.
 *
 * Any existing output file is removed first, so a failed run or a stale dist/
 * from an earlier export of another environment cannot leave the wrong file.
 *
 * One exemption: an UNHOSTED export with neither var set (a local
 * `npm run test:full` or `expo export`) has no environment to publish for. It
 * writes nothing and the path 404s. A hosted build, or any build that sets
 * either var (the legacy cloudbuild staging export sets both without the
 * hosted flag), must resolve or the export fails.
 *
 * @param {{
 *   outputDir: string,
 *   env?: Record<string, string | undefined>,
 *   sourceDir?: string,
 * }} options
 */
export function writeAssetLinks({
  outputDir,
  env = process.env,
  sourceDir = ASSETLINKS_SOURCE_DIR,
}) {
  const target = path.join(outputDir, ".well-known", "assetlinks.json");
  fs.rmSync(target, { force: true });

  const appEnv = env.EXPO_PUBLIC_APP_ENV;
  const frontendUrl = env.EXPO_PUBLIC_FRONTEND_URL;
  const unset = (value) => !String(value ?? "").trim();
  if (!env[HOSTED_BUILD_ENV_NAME] && unset(appEnv) && unset(frontendUrl)) {
    return { environment: null, source: null, target };
  }

  const environment = resolveAssetLinksEnvironment({ appEnv, frontendUrl });
  const source = path.join(sourceDir, ASSETLINKS_SOURCE_FILES[environment]);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  return { environment, source, target };
}

/**
 * True when this file is the process entrypoint. Compares real filesystem
 * paths, not `file://${argv[1]}`: import.meta.url is the percent-encoded
 * realpath, so a space, a non-ASCII byte or a symlink anywhere in the checkout
 * path made the old string test false and the export tail exited 0 having
 * written nothing, skipping the fail-closed assetlinks choice.
 */
function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

// Mirrors generate-web-metadata.mjs: the apex is the canonical crawl host and
// staging/preview override with EXPO_PUBLIC_FRONTEND_URL.
if (isDirectExecution()) {
  const siteUrl = process.env.EXPO_PUBLIC_FRONTEND_URL || "https://gogocash.co";
  const outputDir = resolveOutputDir(process.argv.slice(2));
  const written = finalizeWebRoutes({ outputDir, siteUrl });
  console.log(
    `finalize-web-routes: wrote ${written.length} route shells to ${outputDir} (${written.join(", ")})`,
  );
  const assetLinks = writeAssetLinks({ outputDir });
  console.log(
    assetLinks.environment
      ? `finalize-web-routes: wrote ${path.relative(outputDir, assetLinks.target)} from well-known/${path.basename(assetLinks.source)} (${assetLinks.environment})`
      : "finalize-web-routes: unhosted export with no EXPO_PUBLIC_APP_ENV/FRONTEND_URL; wrote no .well-known/assetlinks.json",
  );
}
