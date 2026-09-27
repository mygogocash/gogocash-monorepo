#!/usr/bin/env node
/**
 * render-icons — render the GoGoCash logo masters into every shipped icon file.
 *
 *   node .claude/skills/gogocash-logo-design/scripts/render-icons.mjs [--out DIR] [--only native,inapp,web,store,email] [--qa] [--write]
 *
 * Default is a dry run: PNG/ICO files land in --out (a fresh temp dir per run,
 * never inside the repo) mirroring their repo paths. --qa adds qa-sheet.png
 * (masks, size ladder, wallpapers, themed icon, grayscale; needs the native,
 * inapp and web groups). --write copies the renders over the committed files,
 * and only when every check passed; review `git diff --stat` before committing.
 * The `email` group is opt-in: see the SKILL for the publish-then-switch order.
 *
 * Masters live in ../assets/masters/*.svg and reference the mark with
 * <use href="#go-mark">; this script inlines ../assets/go-mark.svg at the
 * `<!-- @go-mark -->` marker, so the mark has one source of truth.
 *
 * Needs Playwright's Chromium: the root devDependency @playwright/test
 * (`npm ci` at the repo root in a fresh worktree). Exits non-zero when a size,
 * colour type, transparency, missing-mark, safe-zone or monochrome check fails.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(SKILL_DIR, "../../..");
const MASTERS = path.join(SKILL_DIR, "assets", "masters");
const SAFE_RADIUS = 313; // Android adaptive safe zone: 66dp circle on the 108dp (1024px) canvas.
const MIN_MARK_SHARE = 0.03; // every render must show the white GO on at least 3% of its pixels
const DEFAULT_GROUPS = new Set(["native", "inapp", "web", "store"]);

// rgb: the committed file is RGB today (no alpha channel); the render must be fully opaque.
const TARGETS = [
  { group: "native", out: "apps/app/assets/icon.png", from: "icon.svg", size: 1024, rgb: true },
  { group: "native", out: "apps/app/assets/adaptive-icon.png", from: "adaptive-foreground.svg", size: 1024, check: "safe-zone" },
  { group: "native", out: "apps/app/assets/adaptive-icon-bg.png", from: "adaptive-background.svg", size: 1024, rgb: true, noMark: true },
  { group: "native", out: "apps/app/assets/adaptive-icon-monochrome.png", from: "monochrome.svg", size: 1024, check: "monochrome" },
  // expo-splash-screen draws the image at imageWidth (default 100dp) and resamples the source to
  // imageWidth x density (400px at xxxhdpi), so 512 is sharp without changing the on-screen size.
  { group: "native", out: "apps/app/assets/splash.png", from: "splash.svg", size: 512 },
  { group: "inapp", out: "apps/app/assets/nav/logo.png", from: "logo-tile.svg", size: 512 },
  { group: "inapp", out: "apps/app/assets/favorite-hero-logo.png", from: "logo-tile.svg", size: 240 },
  // Opt-in: emails load EMAIL_LOGO_URL, an immutable-cached R2 object, so this file needs a new key.
  { group: "email", out: "apps/api/assets/email/gogocash-logo.png", from: "logo-tile.svg", size: 512 },
  { group: "web", out: "apps/app/public/favicon-16x16.png", from: "favicon.svg", size: 16 },
  { group: "web", out: "apps/app/public/favicon-32x32.png", from: "favicon.svg", size: 32 },
  { group: "web", out: "apps/app/public/favicon.ico", from: "favicon.svg", ico: [16, 32, 48] },
  { group: "web", out: "apps/app/public/apple-touch-icon.png", from: "icon.svg", size: 180, rgb: true },
  { group: "web", out: "apps/app/public/android-chrome-192x192.png", from: "icon.svg", size: 192 },
  { group: "web", out: "apps/app/public/android-chrome-512x512.png", from: "icon.svg", size: 512 },
  { group: "store", out: "apps/app/store/play/icon-512.png", from: "icon.svg", size: 512, rgb: true },
];

function parseArgs(argv) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const args = { out: path.join(os.tmpdir(), "gogocash-logo-render", stamp), only: DEFAULT_GROUPS, qa: false, write: false };
  const value = (i, flag) => {
    const v = argv[i];
    if (!v || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") args.out = path.resolve(value(++i, a));
    else if (a === "--only") args.only = new Set(value(++i, a).split(","));
    else if (a === "--qa") args.qa = true;
    else if (a === "--write") args.write = true;
    else if (a === "--help" || a === "-h") {
      console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]);
      process.exit(0);
    } else throw new Error(`unknown argument ${a}`);
  }
  // Renders mirror repo-relative paths, so an --out inside the repo would overwrite tracked files.
  const rel = path.relative(fs.realpathSync(REPO), realpathOrSelf(args.out));
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) throw new Error("--out must be outside the repo; use --write to update it");
  return args;
}

function realpathOrSelf(p) {
  // Resolve symlinks (macOS /tmp -> /private/tmp) on the deepest existing ancestor.
  let head = p;
  const tail = [];
  while (!fs.existsSync(head) && path.dirname(head) !== head) {
    tail.unshift(path.basename(head));
    head = path.dirname(head);
  }
  return path.join(fs.realpathSync(head), ...tail);
}

async function loadChromium() {
  for (const spec of ["@playwright/test", "playwright"]) {
    try {
      return (await import(spec)).chromium;
    } catch {}
    try {
      return createRequire(path.join(REPO, "package.json"))(spec).chromium;
    } catch {}
  }
  throw new Error("Playwright not found: run `npm ci` at the repo root (root devDependency @playwright/test).");
}

function inlineMark(masterSvg) {
  const mark = fs.readFileSync(path.join(SKILL_DIR, "assets", "go-mark.svg"), "utf8");
  // Any attribute order (Figma/AI exports reorder them). Strip fill so <use fill="..."> can recolour.
  const paths = [...mark.matchAll(/<path\b[^>]*\/>/g)]
    .map((m) => m[0])
    .filter((el) => /\sid="(go-mark|go-o-counter)"/.test(el))
    .map((el) => el.replace(/\sfill="[^"]*"/, ""));
  if (!paths.some((el) => /\sid="go-mark"/.test(el) && /\sd="[^"]{100,}"/.test(el))) {
    throw new Error('assets/go-mark.svg has no <path id="go-mark" d="..."/>: every render would be missing the mark');
  }
  if (!masterSvg.includes("<!-- @go-mark -->")) throw new Error("master is missing the <!-- @go-mark --> marker");
  return masterSvg.replace("<!-- @go-mark -->", paths.join("\n    "));
}

async function renderSvg(page, svg, size) {
  await page.setViewportSize({ width: size, height: size });
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:transparent">` +
      `<img id="i" src="${src}" width="${size}" height="${size}" style="display:block"></body></html>`,
  );
  await page.waitForFunction(() => document.getElementById("i").complete);
  if (!(await page.evaluate(() => document.getElementById("i").naturalWidth))) {
    throw new Error("SVG did not load: check it parses as XML (for example, no -- inside comments)");
  }
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

// ---- minimal PNG codec (8-bit, non-interlaced RGB/RGBA: what Chromium writes) ----
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error("unsupported PNG (bit depth or interlace)");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  const bpp = { 2: 3, 6: 4 }[colorType];
  if (!bpp) throw new Error(`unsupported PNG colour type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      px[y * stride + x] = (raw[line + x] + pred) & 255;
    }
  }
  return { width, height, bpp, px };
}

function encodePng({ width, height, bpp, px }) {
  const stride = width * bpp;
  const out = Buffer.alloc(height * (stride + 1));
  const rows = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride));
  for (let y = 0; y < height; y++) {
    let best = 0;
    let bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? px[y * stride + x - bpp] : 0;
        const b = y > 0 ? px[(y - 1) * stride + x] : 0;
        const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
        const v = (px[y * stride + x] - [0, a, b, (a + b) >> 1, paeth(a, b, c)][f]) & 255;
        rows[f][x] = v;
        sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) [best, bestSum] = [f, sum];
    }
    out[y * (stride + 1)] = best;
    rows[best].copy(out, y * (stride + 1) + 1);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const head = Buffer.alloc(4);
    const crc = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = bpp === 4 ? 6 : 2;
  return Buffer.concat([
    PNG_SIG,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(out, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Drop the alpha channel of a fully opaque PNG. Returns { buf, translucent }: buf is the RGB
 * PNG, or null when `translucent` pixels exist. Callers must refuse those rather than guess a
 * background (a transparent corner or a blank capture is a bug in the source, not a colour).
 */
function toRgb(png) {
  const { width, height, bpp, px } = decodePng(png);
  if (bpp === 3) return { buf: png, translucent: 0 }; // Chromium already wrote RGB (fully opaque content)
  const rgb = Buffer.alloc(width * height * 3);
  let translucent = 0;
  for (let i = 0; i < width * height; i++) {
    if (px[i * 4 + 3] < 255) translucent++;
    px.copy(rgb, i * 3, i * 4, i * 4 + 3);
  }
  return { buf: translucent ? null : encodePng({ width, height, bpp: 3, px: rgb }), translucent };
}

function packIco(entries) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  let offset = 6 + 16 * entries.length;
  const dir = entries.map(({ size, buf }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(buf.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += buf.length;
    return e;
  });
  return Buffer.concat([head, ...dir, ...entries.map((e) => e.buf)]);
}

// ---- checks ----
function checkTarget(target, buf, size = target.size) {
  const problems = [];
  const { width, height, bpp, px } = decodePng(buf);
  if (width !== size || height !== size) problems.push(`is ${width}x${height}, want ${size}`);
  if (target.rgb && bpp !== 3) problems.push("has an alpha channel, want RGB");
  const alphaAt = (i) => (bpp === 4 ? px[i * 4 + 3] : 255);
  // The mark is white (face gradient bottoms out at #D3F6EA); tiles and glows stay far below 200.
  let markPx = 0;
  for (let i = 0; i < width * height; i++) {
    if (alphaAt(i) >= 200 && Math.min(px[i * bpp], px[i * bpp + 1], px[i * bpp + 2]) >= 200) markPx++;
  }
  if (!target.noMark && markPx < MIN_MARK_SHARE * width * height) {
    problems.push(`the GO mark covers ${((100 * markPx) / (width * height)).toFixed(1)}% of pixels: missing or broken`);
  }
  if (target.check === "safe-zone") {
    let maxR = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (alphaAt(y * width + x) >= 200) maxR = Math.max(maxR, Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2));
      }
    }
    const scaled = (maxR * 1024) / width;
    target.note = `solid radius ${scaled.toFixed(0)}px of ${SAFE_RADIUS}`;
    if (scaled > SAFE_RADIUS) problems.push(`solid pixels reach r=${scaled.toFixed(0)}px, outside the 66dp safe zone`);
  }
  if (target.check === "monochrome") {
    for (let i = 0; i < width * height; i++) {
      const [r, g, b] = px.subarray(i * bpp, i * bpp + 3);
      if (alphaAt(i) > 0 && Math.min(r, g, b) < 245) {
        problems.push("has non-white pixels; the launcher tints this layer, so keep it flat white");
        break;
      }
    }
  }
  return problems;
}

function qaHtml(files) {
  const uri = (rel) => `data:image/png;base64,${files.get(rel).toString("base64")}`;
  const icon = uri("apps/app/assets/icon.png");
  const fg = uri("apps/app/assets/adaptive-icon.png");
  const bg = uri("apps/app/assets/adaptive-icon-bg.png");
  const mono = uri("apps/app/assets/adaptive-icon-monochrome.png");
  const tile = uri("apps/app/assets/nav/logo.png");
  const fav = uri("apps/app/public/favicon-32x32.png");
  const fav16 = uri("apps/app/public/favicon-16x16.png");
  const ladder = [180, 120, 87, 60, 40, 29]
    .map((s) => `<img src="${icon}" style="width:${s}px;height:${s}px;border-radius:22.37%">`)
    .join("");
  const adaptive = (radius, label) =>
    `<figure><div class="ad" style="border-radius:${radius}"><img src="${bg}"><img src="${fg}"></div>` +
    `<figcaption>${label}</figcaption></figure>`;
  return `<!doctype html><html><head><style>
    body{margin:0;padding:32px;width:1336px;font:14px/1.4 -apple-system,system-ui,sans-serif;background:#fff;color:#222}
    h2{font-size:15px;margin:24px 0 10px} .row{display:flex;gap:24px;align-items:flex-end;flex-wrap:wrap}
    .wall{display:flex;gap:22px;align-items:flex-end;padding:28px;border-radius:18px}
    .light{background:linear-gradient(135deg,#f4efe6,#dfe9f5)} .dark{background:linear-gradient(135deg,#1b1f2a,#07090d)}
    .ad{position:relative;width:192px;height:192px;overflow:hidden}
    .ad img{position:absolute;left:-25%;top:-25%;width:150%;height:150%}
    .safe{position:relative;width:288px;height:288px;background:#eee}
    .safe img{position:absolute;inset:0;width:100%;height:100%}
    .safe i{position:absolute;border:2px dashed #e5484d;border-radius:50%;left:19.4%;top:19.4%;width:61.1%;height:61.1%;box-sizing:border-box}
    .safe b{position:absolute;border:2px solid #0a84ff;border-radius:50%;left:16.7%;top:16.7%;width:66.7%;height:66.7%;box-sizing:border-box}
    figure{margin:0;text-align:center} figcaption{margin-top:6px;color:#666}
    .px{image-rendering:pixelated;width:128px;height:128px}
    .tab{display:flex;align-items:center;gap:8px;background:#e9e9ee;border-radius:10px 10px 0 0;padding:8px 14px;width:220px}
    .themed{border-radius:50%} .on-dark{background:#1f2a28} .on-light{background:#d8f8ef}
    .on-dark img{filter:brightness(0) saturate(100%) invert(86%) sepia(19%) saturate(620%) hue-rotate(99deg)}
    .on-light img{filter:brightness(0) saturate(100%) invert(22%) sepia(52%) saturate(1500%) hue-rotate(137deg)}
  </style></head><body>
    <h2>iOS home screen, 180 → 29 px (OS mask ≈ 22.37% radius)</h2>
    <div class="row"><div class="wall light">${ladder}</div><div class="wall dark">${ladder}</div></div>
    <h2>Android adaptive: launcher masks (72dp viewport) and 108dp layer with safe zones</h2>
    <div class="row">${adaptive("50%", "circle")}${adaptive("32%", "squircle")}${adaptive("16%", "rounded square")}
      <figure><div class="safe"><img src="${bg}"><img src="${fg}"><b></b><i></i></div>
      <figcaption>blue = 72dp visible, red dashed = 66dp safe</figcaption></figure></div>
    <h2>Android 13+ themed icon (monochrome layer, launcher-tinted)</h2>
    <div class="row">
      <div class="ad themed on-dark"><img src="${mono}"></div>
      <div class="ad themed on-light"><img src="${mono}"></div>
    </div>
    <h2>Small sizes: favicon 16 / 32 (actual and 4× pixelated) and a browser tab</h2>
    <div class="row"><img src="${fav16}"><img src="${fav}"><img class="px" src="${fav16}"><img class="px" src="${fav}">
      <div class="tab"><img src="${fav16}" width="16" height="16"> GoGoCash — Cashback</div></div>
    <h2>Grayscale (does it still read as GO?) and in-app tile at 48 / 56 / 64 px</h2>
    <div class="row"><img src="${icon}" style="width:120px;border-radius:22.37%;filter:grayscale(1)">
      <div class="wall light"><img src="${tile}" width="48"><img src="${tile}" width="56"><img src="${tile}" width="64"></div>
      <div class="wall dark"><img src="${tile}" width="48"><img src="${tile}" width="56"><img src="${tile}" width="64"></div></div>
  </body></html>`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const targets = TARGETS.filter((t) => args.only.has(t.group));
  if (!targets.length) throw new Error("--only matched no targets (groups: native, inapp, web, store, email)");
  fs.mkdirSync(args.out, { recursive: true });
  fs.rmSync(path.join(args.out, "qa-sheet.png"), { force: true }); // never leave a stale sheet next to fresh renders
  const chromium = await loadChromium();
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const masters = new Map();
  const master = (name) => {
    if (!masters.has(name)) masters.set(name, inlineMark(fs.readFileSync(path.join(MASTERS, name), "utf8")));
    return masters.get(name);
  };
  const files = new Map();
  let failed = false;
  try {
    for (const t of targets) {
      let buf;
      const problems = [];
      if (t.ico) {
        const entries = [];
        for (const size of t.ico) {
          const sibling = `apps/app/public/favicon-${size}x${size}.png`;
          const png = files.get(sibling) ?? (await renderSvg(page, master(t.from), size));
          problems.push(...checkTarget(t, png, size).map((p) => `${size}px entry ${p}`));
          entries.push({ size, buf: png });
        }
        buf = packIco(entries); // 16/32 entries are byte-identical to the sibling PNGs
      } else {
        buf = await renderSvg(page, master(t.from), t.size);
        if (t.rgb) {
          const { buf: rgb, translucent } = toRgb(buf);
          if (translucent) problems.push(`${translucent} translucent px: an RGB target must be an opaque full-bleed square`);
          buf = rgb ?? buf;
        }
        problems.push(...checkTarget(t, buf));
      }
      files.set(t.out, buf);
      const dest = path.join(args.out, t.out);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      const size = t.ico ? t.ico.join("/") : `${t.size}`;
      console.log(`${problems.length ? "FAIL" : "ok  "} ${t.out}  ${size}px  ${buf.length}B${t.note ? `  (${t.note})` : ""}`);
      for (const p of problems) console.log(`       - ${p}`);
      failed ||= problems.length > 0;
    }
    for (const name of new Set(targets.map((t) => t.from))) {
      fs.writeFileSync(path.join(args.out, `rendered-${name}`), master(name)); // standalone preview copies
    }
    if (args.qa) {
      const needed = ["icon.png", "adaptive-icon.png", "adaptive-icon-bg.png", "adaptive-icon-monochrome.png", "nav/logo.png"]
        .map((f) => `apps/app/assets/${f}`)
        .concat(["apps/app/public/favicon-32x32.png", "apps/app/public/favicon-16x16.png"]);
      if (needed.every((f) => files.has(f))) {
        await page.setViewportSize({ width: 1400, height: 900 });
        await page.setContent(qaHtml(files));
        await page.screenshot({ path: path.join(args.out, "qa-sheet.png"), fullPage: true });
        console.log(`qa   ${path.join(args.out, "qa-sheet.png")}`);
      } else console.log("qa   skipped: needs the native, inapp and web groups");
    }
  } finally {
    await browser.close();
  }
  console.log(`\nrendered into ${args.out}`);
  if (failed) {
    console.error("checks failed; nothing written to the repo");
    process.exit(1);
  }
  if (!args.write) {
    console.log("dry run: rerun with --write to overwrite the committed files");
    return;
  }
  for (const [rel, buf] of files) fs.writeFileSync(path.join(REPO, rel), buf);
  console.log(`wrote ${files.size} files into the repo. Next:`);
  const config = fs.readFileSync(path.join(REPO, "apps/app/app.config.js"), "utf8");
  if (files.has("apps/app/assets/adaptive-icon-monochrome.png") && !config.includes("monochromeImage")) {
    console.log('  - add monochromeImage: "./assets/adaptive-icon-monochrome.png" to android.adaptiveIcon in apps/app/app.config.js');
  }
  if (files.has("apps/api/assets/email/gogocash-logo.png")) {
    console.log("  - email logo: new object key, publish it, then switch EMAIL_LOGO_URL (order and Gate 2 in the SKILL)");
  }
  console.log("  - native icon/splash changes ship only in a new EAS build, never OTA");
}

export { decodePng, encodePng, toRgb, packIco };

// Real paths on both sides, so running through a symlink still executes main().
const invokedDirectly = (() => {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
