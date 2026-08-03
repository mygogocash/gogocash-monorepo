/**
 * Sourcemap handling for the Expo Web export.
 *
 * PostHog needs the bundle's sourcemaps to turn minified frames back into real
 * file names, but Dockerfile.web does `COPY dist /usr/share/nginx/html`, so
 * anything left in dist/ is served publicly at the customer web domain.
 * Sourcemaps therefore have to be uploaded and then removed before packaging.
 */

import { execFile } from "node:child_process";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REFERENCING_EXTENSIONS = new Set([".js", ".css", ".mjs", ".cjs"]);

// Anchored to the start of a line so a `sourceMappingURL` that appears inside a
// string literal — which minifiers do emit — is never mistaken for the real
// annotation. Covers both the `//#` (JS) and `/*# ... */` (CSS) forms.
const SOURCE_MAPPING_COMMENT = /^[ \t]*(?:\/\/|\/\*)[#@] sourceMappingURL=.*$\n?/gm;

/** Remove the `sourceMappingURL` annotation so the deleted .map is not requested. */
export function stripSourceMappingComment(code) {
  return code.replace(SOURCE_MAPPING_COMMENT, "");
}

/** Every `.map` file under `bundleDir`, as sorted paths relative to it. */
export async function findSourcemapArtifacts(bundleDir) {
  const entries = await readdir(bundleDir, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".map"))
    .map((entry) => path.relative(bundleDir, path.join(entry.parentPath, entry.name)))
    .sort();
}

/**
 * Delete every sourcemap from the bundle and drop the annotations pointing at
 * them. Returns the removed sourcemaps, relative to `bundleDir`.
 */
export async function stripBundleSourcemaps(bundleDir) {
  const sourcemaps = await findSourcemapArtifacts(bundleDir);

  for (const relativePath of sourcemaps) {
    await rm(path.join(bundleDir, relativePath));
  }

  const entries = await readdir(bundleDir, { recursive: true, withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isFile() || !REFERENCING_EXTENSIONS.has(path.extname(entry.name))) {
      continue;
    }

    const absolutePath = path.join(entry.parentPath, entry.name);
    const contents = await readFile(absolutePath, "utf8");
    const stripped = stripSourceMappingComment(contents);

    if (stripped !== contents) {
      await writeFile(absolutePath, stripped, "utf8");
    }
  }

  return sourcemaps;
}

/**
 * Inject chunk IDs, upload the sourcemaps to PostHog, then strip them from the
 * bundle. The strip and the guard run whatever the upload did, so a missing key
 * or a failing CLI can never leave sourcemaps in something we then publish.
 */
export async function publishWebSourcemaps({ bundleDir, env, log, run }) {
  if (!(await stat(bundleDir).catch(() => null))?.isDirectory()) {
    throw new Error(
      `No web bundle at ${bundleDir}. Run \`npm run export:web -w @gogocash/mobile\` first.`
    );
  }

  const uploaded = Boolean(env.POSTHOG_CLI_API_KEY);
  let removed = [];

  try {
    if (uploaded) {
      // Inject first: it stamps the chunk IDs that tie the served bundle to the
      // uploaded symbol set. Uploading before injecting produces orphan symbols.
      await run("posthog-cli", ["sourcemap", "inject", "--directory", bundleDir], env);
      await run("posthog-cli", ["sourcemap", "upload", "--directory", bundleDir], env);
    } else {
      log(
        "POSTHOG_CLI_API_KEY is not set — skipping sourcemap upload. " +
          "Web stack traces will stay unresolved in PostHog error tracking."
      );
    }
  } finally {
    removed = await stripBundleSourcemaps(bundleDir);
    await assertBundleHasNoSourcemaps(bundleDir);
    log(`Removed ${removed.length} sourcemap(s) from ${bundleDir} before packaging.`);
  }

  return { removed, uploaded };
}

/**
 * Fail the build if any sourcemap would reach the published image.
 * Dockerfile.web copies dist/ verbatim into a public nginx root.
 */
export async function assertBundleHasNoSourcemaps(bundleDir) {
  const leaked = await findSourcemapArtifacts(bundleDir);

  if (leaked.length > 0) {
    throw new Error(
      `Refusing to package the web bundle: ${leaked.length} sourcemap(s) would be served publicly:\n` +
        leaked.map((file) => `  - ${file}`).join("\n")
    );
  }
}

// Pinned rather than @latest: this runs in CI with a personal API key.
// 0.7.8 is the documented minimum for React Native / Expo web bundles.
const POSTHOG_CLI_PACKAGE = "@posthog/cli@0.9.4";

async function runPostHogCli(_command, args, env) {
  const { stdout, stderr } = await execFileAsync("npx", ["--yes", POSTHOG_CLI_PACKAGE, ...args], {
    env: { ...process.env, ...env },
  });

  if (stdout.trim()) console.log(stdout.trim());
  if (stderr.trim()) console.error(stderr.trim());
}

function readCliEnv() {
  // Undefined entries would shadow a real value inherited from process.env.
  return Object.fromEntries(
    ["POSTHOG_CLI_API_KEY", "POSTHOG_CLI_HOST", "POSTHOG_CLI_PROJECT_ID"]
      .map((name) => [name, process.env[name]])
      .filter(([, value]) => typeof value === "string" && value.length > 0)
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  publishWebSourcemaps({
    bundleDir: path.resolve(process.argv[2] ?? "dist"),
    env: readCliEnv(),
    log: (message) => console.log(`[web-sourcemaps] ${message}`),
    run: runPostHogCli,
  }).catch((error) => {
    console.error(`[web-sourcemaps] ${error.message}`);
    process.exitCode = 1;
  });
}
