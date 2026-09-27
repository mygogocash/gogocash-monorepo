#!/usr/bin/env node
/**
 * flatten-rgb — rewrite store screenshots as 24-bit RGB PNGs in place.
 *
 *   node .claude/skills/gogocash-store-screenshots/scripts/flatten-rgb.mjs [--size WxH] <png>...
 *
 * Google Play wants "JPEG or 24-bit PNG (no alpha)" and the committed store
 * PNGs are RGB. The editor's html-to-image export carries an alpha channel even
 * when every pixel is opaque. Files that really are translucent (a transparent
 * gutter or an unpainted screen) are refused rather than composited, because
 * shipping them would hide an export bug. --size also refuses any other
 * dimensions: scripts/store-release-agent-preflight.mjs only checks store/play,
 * so use it for the iPhone set (--size 1320x2868).
 */
import fs from "node:fs";
import { decodePng, toRgb } from "../../gogocash-logo-design/scripts/render-icons.mjs";

const args = process.argv.slice(2);
let want = null;
if (args[0] === "--size") {
  const m = /^(\d+)x(\d+)$/.exec(args[1] ?? "");
  if (!m) {
    console.error("--size needs WxH, e.g. --size 1320x2868");
    process.exit(2);
  }
  want = { width: Number(m[1]), height: Number(m[2]) };
  args.splice(0, 2);
}
if (!args.length) {
  console.error("usage: flatten-rgb.mjs [--size WxH] <png>...");
  process.exit(2);
}
for (const file of args) {
  const input = fs.readFileSync(file);
  const { width, height, bpp } = decodePng(input);
  if (want && (width !== want.width || height !== want.height)) {
    console.error(`FAIL ${file}: ${width}x${height}, want ${want.width}x${want.height}`);
    process.exitCode = 1;
    continue;
  }
  const { buf, translucent } = toRgb(input);
  if (translucent) {
    console.error(`FAIL ${file}: ${translucent} translucent px; fix the slide and re-export`);
    process.exitCode = 1;
    continue;
  }
  if (bpp === 4) fs.writeFileSync(file, buf);
  console.log(`${bpp === 4 ? "rgb " : "ok  "} ${file}  ${width}x${height}`);
}
