import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildWebEnvManifest,
  ENV_MANIFEST_FILENAME,
  serializeEnvManifest,
} from "./webEnvManifest.mjs";
import { GENERATED_WEB_METADATA_FILES } from "./webMetadataContent.mjs";
import { assertWebExportEnv } from "./webExportEnvGuard.mjs";

// Runs before `expo export`. A hosted build that lost its EXPO_PUBLIC_* args
// must fail here rather than ship a bundle pointed at the wrong environment.
assertWebExportEnv(process.env);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(__dirname, "..");
const publicDir = path.join(mobileRoot, "public");
// Production apex is the canonical crawl host; staging/preview builds still
// override via EXPO_PUBLIC_FRONTEND_URL.
const fallbackSiteUrl = "https://gogocash.co";
const siteUrl = process.env.EXPO_PUBLIC_FRONTEND_URL || fallbackSiteUrl;
// The API catalog names this build's API. Hosted builds always set it
// (assertWebExportEnv above); the fallback only serves local exports.
const fallbackApiUrl = "https://api.gogocash.co";
const apiUrl = process.env.EXPO_PUBLIC_API_URL || fallbackApiUrl;

// EVERY FILE WRITTEN BELOW IS GITIGNORED (see .gitignore "Generated web
// metadata"). They are environment-specific build outputs: their content
// changes with EXPO_PUBLIC_FRONTEND_URL, so committing them means any local
// build for a non-staging environment dirties the working tree and risks a
// placeholder host being committed. Do not re-add them to git — assert the
// generators in web-metadata-content.test.ts instead.
fs.mkdirSync(publicDir, { recursive: true });
for (const file of GENERATED_WEB_METADATA_FILES) {
  const target = path.join(publicDir, file.name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, file.build(siteUrl, { apiUrl }));
}
// Cross-environment build-reuse guard (#646). public/ is copied verbatim into
// the export output, so this ships alongside the bundle and lets
// scripts/railway-acceptance.sh ask the DEPLOYED artifact which API host it was
// built against — the one question a bundle grep cannot answer.
fs.writeFileSync(
  path.join(publicDir, ENV_MANIFEST_FILENAME),
  serializeEnvManifest(buildWebEnvManifest(process.env))
);
