// Solana dApp Store listing kit (#2998): image sizes, copy limits, URLs, and
// no crypto or payout claims in any public text or file name. Dependency-free:
// PNG headers are read straight from disk.
//
//   node --test apps/app/store/dappstore/listing.test.mjs
//
// The app gate runs it too, through src/__tests__/dappstore-listing-kit.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PLAY_DIR = path.resolve(DIR, "../play");

const FIXED_IMAGES = [
  { file: "icon-512.png", width: 512, height: 512 },
  { file: "banner-1200x600.png", width: 1200, height: 600 },
  { file: "feature-graphic-1200x1200.png", width: 1200, height: 1200 },
];
const SCREENSHOT_NAME = /^screenshot-(\d+)-[a-z0-9-]+\.png$/;
const MIN_SCREENSHOTS = 4;
const MIN_SCREENSHOT_WIDTH = 1080;

const LOCALES = ["en-US", "th"];
// Field limits in code points. name: the dApp publishing schema's maxLength 32;
// short_description: #2998 (stricter than the schema's 50); the rest are house
// limits (Play's 4000 for the long description).
const LIMITS = { name: 32, short_description: 30, long_description: 4000, release_notes: 500 };
const LISTING_FIELDS = ["name", "short_description", "long_description"];
const GLOBAL_FIELDS = ["website", "privacy_policy_url", "license_url", "copyright_url", "copyright", "support_email"];

// Counsel has not cleared USDC or crypto payouts (#2998), so public copy and
// file names must not mention them. English and Thai.
const BANNED = [
  /usdc/i,
  /usdt/i,
  /stable\s*coin/i,
  /crypto/i,
  /solana/i,
  /\bsol\b/i,
  /\btokens?\b/i,
  /block\s*chain/i,
  /web\s*3/i,
  /\bnfts?\b/i,
  /bitcoin/i,
  /\bbtc\b/i,
  /on-?chain/i,
  /airdrop/i,
  /\bdefi\b/i,
  /pay-?outs?/i,
  /seed\s*vault/i,
  /คริปโต/,
  /โทเคน/,
  /โทเค็น/,
  /บล็อกเชน/,
  /เหรียญดิจิทัล/,
  /สเตเบิลคอยน์/,
];

const ALLOWED_ENTRIES = new Set([
  "LISTING.md",
  "REVIEW-NOTES.md",
  "PORTAL-CHECKLIST.md",
  "listing.test.mjs",
  "src",
  ...FIXED_IMAGES.map((image) => image.file),
]);
// Finder metadata: gitignored (root .gitignore), so CI never sees it, but it
// must not turn a local gate red.
const OS_METADATA = new Set([".DS_Store"]);

// The reviewer-notes block keeps this placeholder instead of a crypto-payout
// statement while REVIEW-NOTES.md still documents the crypto-rail blocker.
const CRYPTO_STATEMENT_PLACEHOLDER = "<crypto-payout statement: pending the crypto-rail decision, see the blocker above>";
const BLOCKER_HEADING = /^## Blocker: the binary still has a crypto payout rail$/m;

const read = (name) => fs.readFileSync(path.join(DIR, name), "utf8");
const codePoints = (value) => [...value].length;

/** Width, height, bit depth and colour type from the IHDR chunk (bytes 8-28). */
function readPngHeader(file) {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(29);
    fs.readSync(fd, head, 0, 29, 0);
    assert.equal(head.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${path.basename(file)} is not a PNG`);
    assert.equal(head.toString("ascii", 12, 16), "IHDR", `${path.basename(file)} has no IHDR first`);
    return { width: head.readUInt32BE(16), height: head.readUInt32BE(20), bitDepth: head[24], colorType: head[25] };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Every `<!-- field: <locale> <key> [max=N] -->` marker followed by a ```text
 * block, and the optional `Characters: N / M` line after it.
 */
function parseFields(markdown) {
  const fields = [];
  const pattern =
    /<!-- field: (\S+) (\S+)(?: max=(\d+))? -->\n```text\n([\s\S]*?)\n```(?:\n\n(?:Characters: (\d+) \/ (\d+)))?/g;
  for (const m of markdown.matchAll(pattern)) {
    fields.push({
      locale: m[1],
      key: m[2],
      max: m[3] === undefined ? undefined : Number(m[3]),
      value: m[4],
      statedCount: m[5] === undefined ? undefined : Number(m[5]),
      statedMax: m[6] === undefined ? undefined : Number(m[6]),
    });
  }
  return fields;
}

const listingFields = parseFields(read("LISTING.md"));
const reviewFields = parseFields(read("REVIEW-NOTES.md"));
const publicFields = [...listingFields, ...reviewFields];
const field = (fields, locale, key) => fields.find((f) => f.locale === locale && f.key === key);

function screenshots() {
  return fs
    .readdirSync(DIR)
    .filter((name) => SCREENSHOT_NAME.test(name))
    .sort((a, b) => Number(a.match(SCREENSHOT_NAME)[1]) - Number(b.match(SCREENSHOT_NAME)[1]));
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? [full, ...walk(full)] : [full];
  });
}

/** The <text> elements of an SVG source. */
function svgText(svg) {
  return [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1]);
}

/**
 * Everything an SVG source can show or announce: the whole markup (<text>,
 * <title>, <desc>, aria-label and title attributes, future elements) minus XML
 * comments, which are maintainer notes, and data: URIs, whose base64 is noise.
 */
function svgScannable(svg) {
  return svg.replace(/<!--[\s\S]*?-->/g, " ").replace(/data:[^"')\s]+/g, " ");
}

test("icon, banner and feature graphic are opaque RGB PNGs of the exact size", () => {
  for (const { file, width, height } of FIXED_IMAGES) {
    const head = readPngHeader(path.join(DIR, file));
    assert.deepEqual([head.width, head.height], [width, height], `${file} size`);
    assert.equal(head.bitDepth, 8, `${file} bit depth`);
    assert.equal(head.colorType, 2, `${file} must be RGB with no alpha channel`);
  }
});

test("at least four portrait screenshots, 1080 px wide or more, one shared size, numbered 1..N", () => {
  const shots = screenshots();
  assert.ok(shots.length >= MIN_SCREENSHOTS, `want ${MIN_SCREENSHOTS}+ screenshots, found ${shots.length}`);
  assert.deepEqual(
    shots.map((name) => Number(name.match(SCREENSHOT_NAME)[1])),
    shots.map((_, i) => i + 1),
    "screenshots are numbered 1..N with no gaps",
  );
  const sizes = new Set();
  for (const name of shots) {
    const head = readPngHeader(path.join(DIR, name));
    assert.ok(head.height > head.width, `${name} must be portrait`);
    assert.ok(head.width >= MIN_SCREENSHOT_WIDTH, `${name} is ${head.width} px wide`);
    assert.equal(head.colorType, 2, `${name} must be RGB with no alpha channel`);
    sizes.add(`${head.width}x${head.height}`);
  }
  assert.equal(sizes.size, 1, `screenshots share one size, found ${[...sizes].join(", ")}`);
});

test("the listing folder holds only the kit's own files", () => {
  for (const name of fs.readdirSync(DIR)) {
    if (OS_METADATA.has(name)) continue;
    assert.ok(ALLOWED_ENTRIES.has(name) || SCREENSHOT_NAME.test(name), `unexpected file ${name}`);
  }
});

test("every locale has a name, short and long description within the limits, with true counts", () => {
  for (const locale of LOCALES) {
    for (const key of LISTING_FIELDS) {
      assert.ok(field(listingFields, locale, key), `LISTING.md is missing ${locale} ${key}`);
    }
    assert.ok(field(reviewFields, locale, "release_notes"), `REVIEW-NOTES.md is missing ${locale} release_notes`);
  }
  for (const f of publicFields.filter((f) => f.locale !== "global")) {
    const where = `${f.locale} ${f.key}`;
    const limit = LIMITS[f.key];
    assert.ok(limit, `${where} has no known limit`);
    assert.equal(f.max, limit, `${where} marker must say max=${limit}`);
    assert.equal(f.statedMax, limit, `${where} must state its limit as ${limit}`);
    const count = codePoints(f.value);
    assert.ok(f.value.trim().length > 0, `${where} is empty`);
    assert.equal(f.value, f.value.trim(), `${where} has leading or trailing whitespace`);
    assert.ok(count <= limit, `${where} is ${count} characters, limit ${limit}`);
    assert.equal(f.statedCount, count, `${where} states ${f.statedCount} characters, actual ${count}`);
  }
});

test("URLs, support e-mail and copyright are set, and match the Play listing", () => {
  for (const key of GLOBAL_FIELDS) {
    assert.ok(field(listingFields, "global", key), `LISTING.md is missing global ${key}`);
  }
  const value = (key) => field(listingFields, "global", key).value;
  for (const key of ["website", "privacy_policy_url", "license_url", "copyright_url"]) {
    assert.match(value(key), /^https:\/\/[^\s]+$/, `${key} must be an https URL`);
  }
  assert.equal(value("privacy_policy_url"), "https://gogocash.co/privacy-notice");
  assert.equal(value("license_url"), "https://gogocash.co/terms-of-service");
  assert.match(value("copyright"), /^© 20\d\d GoGoCash\b/);

  const play = fs.readFileSync(path.join(PLAY_DIR, "LISTING.md"), "utf8");
  assert.ok(play.includes(value("privacy_policy_url")), "privacy URL must be the Play listing's");
  const playEmail = play.match(/Contact email:\s*([^\s,]+@[^\s,]+)/)?.[1];
  assert.equal(value("support_email"), playEmail, "support e-mail must be the Play listing's contact e-mail");
});

const reviewerNotesBlock = (notes) => notes.match(/<!-- reviewer-notes -->\n```text\n([\s\S]*?)\n```/)?.[1];

test("reviewer notes keep the credentials as Portal-only placeholders", () => {
  const block = reviewerNotesBlock(read("REVIEW-NOTES.md"));
  assert.ok(block, "REVIEW-NOTES.md has a reviewer-notes block");
  assert.match(block, /^\d\. E-mail: <entered in the Portal only>$/m);
  assert.match(block, /^\d\. Password: <entered in the Portal only>$/m);
  for (const statement of [/No in-app purchases/, /disabled on this build/, /No over-the-air updates/]) {
    assert.match(block, statement);
  }
});

test("reviewer notes make no crypto-payout claim until the crypto-rail decision is made", () => {
  const notes = read("REVIEW-NOTES.md");
  const block = reviewerNotesBlock(notes);
  assert.ok(block, "REVIEW-NOTES.md has a reviewer-notes block");
  if (BLOCKER_HEADING.test(notes)) {
    // Gate 1 open: the binary still has a crypto rail, so the paste-ready
    // block carries a visible placeholder and no claim either way.
    assert.ok(
      block.split("\n").includes(`- ${CRYPTO_STATEMENT_PLACEHOLDER}`),
      "while the blocker section stands, the block keeps the crypto-payout placeholder line",
    );
    assert.doesNotMatch(block, /\bno crypto\b/i, "the block must not claim there are no crypto payouts while the blocker stands");
  } else {
    // Decision made and the blocker section removed: the placeholder must be
    // replaced with the chosen statement (no crypto payouts, or a disclosure).
    assert.ok(!block.includes(CRYPTO_STATEMENT_PLACEHOLDER), "replace the crypto-payout placeholder with the decided statement");
    assert.match(block, /crypto/i, "the block states the build's crypto-payout status");
  }
});

test("no public text, SVG source or file name mentions crypto, tokens or payouts", () => {
  const svgs = fs
    .readdirSync(path.join(DIR, "src"))
    .filter((name) => name.endsWith(".svg"))
    .map((name) => ({ name, svg: fs.readFileSync(path.join(DIR, "src", name), "utf8") }));
  assert.ok(svgs.length > 0, "the graphics have SVG sources to scan");
  for (const { name, svg } of svgs) {
    assert.ok(svgText(svg).length > 0, `src/${name} has visible text to scan`);
  }
  const texts = [
    ...publicFields.map((f) => ({ where: `${f.locale} ${f.key}`, text: f.value })),
    ...svgs.map(({ name, svg }) => ({ where: `src/${name}`, text: svgScannable(svg) })),
    ...walk(DIR).map((file) => ({ where: "file name", text: path.relative(DIR, file) })),
  ];
  for (const { where, text } of texts) {
    for (const pattern of BANNED) {
      const hit = text.match(pattern);
      const excerpt = hit ? text.slice(Math.max(0, hit.index - 40), hit.index + 40) : "";
      assert.equal(hit, null, `${where}: ${JSON.stringify(excerpt)} matches ${pattern}`);
    }
  }
});
