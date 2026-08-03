#!/usr/bin/env node
// Publishes the committed transactional-email brand assets to the public R2
// bucket for one environment.
//
// GH #1157: `EMAIL_LOGO_URL` defaulted to an object key that no build or deploy
// step ever wrote. Staging had a hand-uploaded copy, production did not, so every
// branded email sent from production rendered a broken-image box. Keeping the
// asset in git and shipping it with this script makes the URL a promise the repo
// actually keeps.
//
// Usage (per environment, with that environment's R2 credentials in the env):
//   node scripts/publish-email-assets.mjs --dry-run
//   node scripts/publish-email-assets.mjs
//
// Required env: R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET,
// R2_PUBLIC_BASE_URL. Credential values are never printed.

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// @aws-sdk/client-s3 belongs to the gogocash-api workspace, not to the repo
// root, and npm does not always hoist it. Resolve it from that workspace rather
// than declaring a root dependency this script does not own — and lazily, so
// `--dry-run` works with nothing installed.
function loadS3() {
  try {
    return createRequire(resolve(repoRoot, "apps/api/package.json"))(
      "@aws-sdk/client-s3",
    );
  } catch {
    throw new Error(
      "@aws-sdk/client-s3 not found. Run `npm ci` so the gogocash-api workspace dependencies are installed.",
    );
  }
}

// Mirrors apps/api/src/email/logo-asset.ts. That module is TypeScript compiled
// for Nest, so the key is restated here rather than imported; the assertion test
// in apps/api/src/email/logo-asset.spec.ts fails if the two ever drift.
const ASSETS = [
  {
    sourcePath: "apps/api/assets/email/gogocash-logo.png",
    objectKey: "email/gogocash-logo.png",
    contentType: "image/png",
  },
];

const CACHE_CONTROL = "public, max-age=31536000, immutable";

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

function publicUrlFor(publicBaseUrl, objectKey) {
  return `${publicBaseUrl.replace(/\/+$/, "")}/${objectKey.replace(/^\/+/, "")}`;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const bucket = requiredEnv("R2_BUCKET");
  const publicBaseUrl = requiredEnv("R2_PUBLIC_BASE_URL");
  let client = null;
  let PutObjectCommand = null;
  if (!dryRun) {
    const s3 = loadS3();
    PutObjectCommand = s3.PutObjectCommand;
    client = new s3.S3Client({
      region: "auto",
      endpoint: requiredEnv("R2_ENDPOINT"),
      credentials: {
        accessKeyId: requiredEnv("R2_ACCESS_KEY_ID"),
        secretAccessKey: requiredEnv("R2_SECRET_ACCESS_KEY"),
      },
    });
  }

  for (const asset of ASSETS) {
    const body = await readFile(resolve(repoRoot, asset.sourcePath));
    const url = publicUrlFor(publicBaseUrl, asset.objectKey);

    if (dryRun) {
      console.log(
        `[dry-run] would upload ${asset.sourcePath} (${body.byteLength} bytes) -> ${bucket}/${asset.objectKey}`,
      );
      console.log(`[dry-run] public URL: ${url}`);
      continue;
    }

    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: asset.objectKey,
        Body: body,
        ContentType: asset.contentType,
        CacheControl: CACHE_CONTROL,
      }),
    );
    console.log(`uploaded ${asset.objectKey} -> ${url}`);
  }

  console.log(
    dryRun
      ? "[dry-run] no objects written. Re-run without --dry-run to publish."
      : "Done. Verify with: curl -sSI <public URL> | head -1",
  );
}

main().catch((error) => {
  console.error(`[publish-email-assets] ${error.message}`);
  process.exitCode = 1;
});
