#!/usr/bin/env node
/**
 * render-graphics: render the Solana dApp Store banner and feature graphic
 * from the SVG sources next to this file.
 *
 *   node apps/app/store/dappstore/src/render-graphics.mjs [--out DIR]
 *
 * Writes banner-1200x600.png and feature-graphic-1200x1200.png into
 * apps/app/store/dappstore/ (or --out DIR). Every <image href> that is not a
 * data: URI is inlined from disk (the sources point at the shipped app icon,
 * apps/app/assets/icon.png), and the DM Sans brand font is embedded from
 * @expo-google-fonts/dm-sans, so the render never depends on system fonts.
 *
 * Needs Playwright's Chromium: the root devDependency @playwright/test (the
 * same renderer as .claude/skills/gogocash-logo-design/scripts/render-icons.mjs;
 * run `npm ci` at the repo root in a fresh worktree). Exits non-zero when a font
 * face fails to load, an image is missing, or an output is not an opaque RGB
 * PNG of the exact size.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const LISTING_DIR = path.resolve(SRC_DIR, "..");
const APP_DIR = path.resolve(LISTING_DIR, "../..");
const REPO = path.resolve(APP_DIR, "../..");

const TARGETS = [
  { from: "banner-1200x600.svg", out: "banner-1200x600.png", width: 1200, height: 600 },
  { from: "feature-graphic-1200x1200.svg", out: "feature-graphic-1200x1200.png", width: 1200, height: 1200 },
];

const FONT_FACES = [
  { weight: 500, file: "500Medium/DMSans_500Medium.ttf" },
  { weight: 700, file: "700Bold/DMSans_700Bold.ttf" },
  { weight: 800, file: "800ExtraBold/DMSans_800ExtraBold.ttf" },
];

function parseArgs(argv) {
  const args = { out: LISTING_DIR };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) throw new Error("--out needs a value");
      args.out = path.resolve(v);
    } else if (a === "--help" || a === "-h") {
      console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]);
      process.exit(0);
    } else throw new Error(`unknown argument ${a}`);
  }
  return args;
}

async function loadChromium() {
  for (const spec of ["@playwright/test", "playwright"]) {
    try {
      return createRequire(path.join(REPO, "package.json"))(spec).chromium;
    } catch {}
  }
  throw new Error("Playwright not found: run `npm ci` at the repo root (root devDependency @playwright/test).");
}

function fontFaceCss() {
  const requireFromApp = createRequire(path.join(APP_DIR, "package.json"));
  return FONT_FACES.map(({ weight, file }) => {
    const ttf = fs.readFileSync(requireFromApp.resolve(`@expo-google-fonts/dm-sans/${file}`));
    return (
      `@font-face{font-family:"DM Sans";font-style:normal;font-weight:${weight};` +
      `src:url(data:font/ttf;base64,${ttf.toString("base64")}) format("truetype");}`
    );
  }).join("\n");
}

/** Replace every non-data: <image href> with a PNG data URI resolved next to the SVG. */
function inlineImages(svg, svgDir) {
  return svg.replace(/(<image\b[^>]*?\shref=")([^"]+)(")/g, (match, head, href, tail) => {
    if (href.startsWith("data:")) return match;
    const file = path.resolve(svgDir, href);
    if (!file.endsWith(".png") || !fs.existsSync(file)) throw new Error(`image ${href} does not resolve to a PNG`);
    return `${head}data:image/png;base64,${fs.readFileSync(file).toString("base64")}${tail}`;
  });
}

function pngHeader(buf) {
  const sig = "89504e470d0a1a0a";
  if (buf.subarray(0, 8).toString("hex") !== sig || buf.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("not a PNG");
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bitDepth: buf[24], colorType: buf[25] };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(args.out, { recursive: true });
  const css = fontFaceCss();
  const chromium = await loadChromium();
  const browser = await chromium.launch();
  let failed = false;
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const t of TARGETS) {
      const svg = inlineImages(fs.readFileSync(path.join(SRC_DIR, t.from), "utf8"), SRC_DIR);
      await page.setViewportSize({ width: t.width, height: t.height });
      await page.setContent(
        `<!doctype html><html><head><style>${css}\nhtml,body{margin:0;background:#00CC99}svg{display:block}</style></head>` +
          `<body>${svg}</body></html>`,
      );
      const loaded = await page.evaluate(async (weights) => {
        await Promise.all(weights.map((w) => document.fonts.load(`${w} 40px "DM Sans"`)));
        await document.fonts.ready;
        await Promise.all(
          [...document.querySelectorAll("image")].map((el) => {
            const img = new Image();
            img.src = el.getAttribute("href");
            return img.decode();
          }),
        );
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return weights.filter((w) => document.fonts.check(`${w} 40px "DM Sans"`)).length;
      }, FONT_FACES.map((f) => f.weight));
      const problems = [];
      if (loaded !== FONT_FACES.length) problems.push(`only ${loaded}/${FONT_FACES.length} DM Sans faces loaded`);
      const buf = await page.screenshot({ clip: { x: 0, y: 0, width: t.width, height: t.height } });
      const head = pngHeader(buf);
      if (head.width !== t.width || head.height !== t.height) problems.push(`is ${head.width}x${head.height}`);
      if (head.colorType !== 2 || head.bitDepth !== 8) problems.push(`colour type ${head.colorType}, want 8-bit RGB`);
      const dest = path.join(args.out, t.out);
      if (!problems.length) fs.writeFileSync(dest, buf);
      console.log(`${problems.length ? "FAIL" : "ok  "} ${path.relative(REPO, dest)}  ${t.width}x${t.height}  ${buf.length}B`);
      for (const p of problems) console.log(`       - ${p}`);
      failed ||= problems.length > 0;
    }
  } finally {
    await browser.close();
  }
  if (failed) {
    console.error("checks failed; failing files were not written");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
