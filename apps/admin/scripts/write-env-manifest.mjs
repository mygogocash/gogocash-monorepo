import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertAdminEnv,
  buildAdminEnvManifest,
  ENV_MANIFEST_FILENAME,
  serializeEnvManifest,
} from "./envManifest.mjs";

// Runs before `next build` (see the build / build:standalone scripts). Writes
// the cross-environment build-reuse manifest (#646) into public/ so the built
// image serves it at /env-manifest.json.
const adminRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const publicDir = path.join(adminRoot, "public");

const requirePublicApiUrl = process.argv.includes("--require-public-api-url");
assertAdminEnv(process.env, { requirePublicApiUrl });
fs.mkdirSync(publicDir, { recursive: true });
fs.writeFileSync(
  path.join(publicDir, ENV_MANIFEST_FILENAME),
  serializeEnvManifest(buildAdminEnvManifest(process.env)),
);
