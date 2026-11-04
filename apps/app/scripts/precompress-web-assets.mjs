#!/usr/bin/env node
/**
 * Write a Brotli twin (`x.js.br`) beside every web bundle, for nginx to serve
 * to clients that accept br (#3929). nginx:alpine has no brotli module, so the
 * compression happens here, once per build, at maximum quality.
 *
 * Run it LAST, after anything that rewrites bundles: the Depot build injects
 * PostHog chunk ids into every `.js` after `expo export`, and a twin made
 * before that would serve different bytes than its `.js`. Only `.js` under
 * `_expo/static/js/` is compressed, never a source map: a `.js.map.br` would
 * slip past both the Dockerfiles' `*.map` deletion and nginx's `\.map$` 404.
 *
 * Every twin is decompressed and compared with its source before the build
 * moves on.
 *
 * Usage: node scripts/precompress-web-assets.mjs --dir <export dir>
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

/** nginx's gzip_min_length: below this, compression costs more than it saves. */
export const MIN_BYTES = 1024;

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

export function precompressWebAssets(exportDir) {
  const jsDir = path.join(exportDir, "_expo", "static", "js");
  if (!fs.existsSync(jsDir)) {
    throw new Error(`No bundles at ${jsDir}. Run after \`expo export --platform web\`.`);
  }
  let written = 0;
  let rawBytes = 0;
  let brBytes = 0;
  for (const file of walk(jsDir)) {
    if (!file.endsWith(".js")) continue;
    const source = fs.readFileSync(file);
    if (source.length < MIN_BYTES) continue;
    const compressed = zlib.brotliCompressSync(source, {
      params: {
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: source.length,
      },
    });
    if (!zlib.brotliDecompressSync(compressed).equals(source)) {
      throw new Error(`Brotli round trip changed ${file}.`);
    }
    fs.writeFileSync(`${file}.br`, compressed);
    written += 1;
    rawBytes += source.length;
    brBytes += compressed.length;
  }
  if (written === 0) {
    throw new Error(`No bundle in ${jsDir} reached ${MIN_BYTES} bytes; nothing to compress.`);
  }
  return { brBytes, rawBytes, written };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = process.argv.indexOf("--dir");
  const dir = flag === -1 ? undefined : process.argv[flag + 1];
  if (!dir) {
    console.error("Usage: precompress-web-assets.mjs --dir <export dir>");
    process.exit(2);
  }
  const { brBytes, rawBytes, written } = precompressWebAssets(path.resolve(dir));
  const mb = (bytes) => (bytes / (1024 * 1024)).toFixed(2);
  console.log(
    `precompress-web-assets: ${written} Brotli twins, ${mb(rawBytes)} MB -> ${mb(brBytes)} MB`,
  );
}
