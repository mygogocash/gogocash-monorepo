// No tracked image asset may carry magic bytes for a parser with an unfixable
// infinite-loop advisory (Dependabot #90 / #91).
//
// WHY THIS EXISTS
//
// `image-size@1.2.1` reaches our tree through exactly one path,
// `apps/app > expo > @expo/metro > metro > image-size`, and metro calls it on
// every committed asset during `expo export`. Two HIGH advisories against it
// have NO FIX ON ANY PUBLISHED VERSION:
//
//   GHSA-w3rx-r6r6-pgpr / CVE-2025-71330 — ICNS parser, zero-length entry
//   GHSA-5p2g-fcmc-qvqq / CVE-2025-71329 — JXL parser, zero-sized box
//
// Both are CWE-835: the read offset never advances, so the loop never exits.
// The vulnerable range `<= 2.0.2` covers every release on both the 1.x and 2.x
// lines, and upstream is an archived repository. There is no version to move to
// and no override that helps. The full reachability record, including why this
// is build-time only and not customer-facing, lives in
// knowledge/practice/security-baseline.md.
//
// So the only remaining control is the input side: make sure no asset in the
// repo can trigger the parser in the first place.
//
// WHY IT SNIFFS BYTES AND NOT EXTENSIONS
//
// `image-size` dispatches on magic bytes and says so in its own source ("don't
// rely on the extension"). A file called `.png` carrying ICNS bytes reaches the
// ICNS parser. That is not hypothetical here — four tracked `.png` files
// already begin `ff d8 ff e0` (JPEG), so content that disagrees with the
// extension is the existing status quo and passed review. An extension
// allowlist would therefore be security theatre; this test reads the bytes.
//
// Deliberately NOT asserted: that extension matches content. That is a
// different (cosmetic) concern, it has six pre-existing violations, and
// coupling the two would mean the security check gets disabled to land an
// unrelated asset rename.
//
// Trivy coverage is time-dependent: its 2026-08-07 DB missed both advisories,
// while a fresh 2026-08-08 DB reports them. Trivy now enforces the dated risk
// acceptance; this test is the input-side control that makes it defensible.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { scrubGitEnv } from "./lib/scrub-git-env.mjs";
import { openSync, readSync, closeSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Extensions worth reading. Intentionally broad: metro's own image allowlist is
// narrower, but a future config change could widen it, and reading a few
// hundred file headers costs milliseconds.
const IMAGE_EXTENSIONS =
  /\.(png|jpe?g|gif|webp|bmp|psd|tiff?|ktx|ico|icns|heic|heif|jxl|avif|svg)$/i;

test("assets > SVG filenames cannot bypass dangerous magic-byte detection", () => {
  assert.match("crafted.svg", IMAGE_EXTENSIONS);
  assert.equal(
    dangerousFormat(Buffer.concat([Buffer.from("icns", "ascii"), Buffer.alloc(4)])),
    "ICNS (GHSA-w3rx-r6r6-pgpr)",
  );
});

// ISOBMFF brands handled by image-size's HEIF path. `findBox` in 1.2.1 already
// guards its offset (`offset += box.size > 0 ? box.size : 8`), so HEIF is NOT
// currently loopable — these are listed because the guard is one refactor away
// from regressing, and because a HEIF-family asset has no legitimate reason to
// be in this repo.
const ISOBMFF_HEIF_BRANDS = new Set([
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "hevm",
  "hevs",
  "mif1",
  "msf1",
  "avif",
  "avis",
]);

/** Returns a vulnerable-parser name, or null when the header is benign. */
function dangerousFormat(head) {
  // ICNS — 'icns' magic. Loops forever on a zero-valued entry length.
  if (head.length >= 4 && head.toString("ascii", 0, 4) === "icns") {
    return "ICNS (GHSA-w3rx-r6r6-pgpr)";
  }
  // JXL bare codestream — 0xFF 0x0A.
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0x0a) {
    return "JXL codestream (GHSA-5p2g-fcmc-qvqq)";
  }
  // JXL ISOBMFF container — fixed 12-byte signature.
  if (
    head.length >= 12 &&
    head.toString("hex", 0, 12) === "0000000c4a584c200d0a870a"
  ) {
    return "JXL container (GHSA-5p2g-fcmc-qvqq)";
  }
  // HEIF family — ....ftyp<brand>
  if (head.length >= 12 && head.toString("ascii", 4, 8) === "ftyp") {
    const brand = head.toString("ascii", 8, 12).toLowerCase();
    if (ISOBMFF_HEIF_BRANDS.has(brand)) {
      return `HEIF-family ISOBMFF brand '${brand}' (GHSA-5p2g-fcmc-qvqq)`;
    }
  }
  return null;
}

function trackedImageFiles() {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    env: scrubGitEnv(),
  });
  return out.split("\0").filter((file) => file && IMAGE_EXTENSIONS.test(file));
}

function readHeader(absolutePath, bytes = 32) {
  let fd;
  try {
    fd = openSync(absolutePath, "r");
  } catch {
    return null; // tracked but not present in this checkout — not our problem
  }
  try {
    const buffer = Buffer.alloc(bytes);
    const read = readSync(fd, buffer, 0, bytes, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

test("assets > tracked images stay outside the reviewed image-size parser risk boundary", () => {
  const files = trackedImageFiles();

  // Guard the guard: if the glob or `git ls-files` ever silently returns
  // nothing, the assertion below would pass vacuously and this file would
  // become decoration. The repo has ~800 tracked image assets.
  assert.ok(
    files.length > 100,
    `expected to scan hundreds of tracked image assets, found ${files.length} — the file listing is broken, not the assets`,
  );

  const offenders = [];
  for (const file of files) {
    const head = readHeader(resolve(repoRoot, file));
    if (!head) continue;
    const format = dangerousFormat(head);
    if (format) offenders.push({ file, format });
  }

  assert.deepEqual(
    offenders,
    [],
    "a tracked asset carries forbidden ICNS/JXL/HEIF-family magic bytes inside the reviewed image-size risk boundary. ICNS/JXL can loop on malformed input with NO published fix; HEIF is prohibited prophylactically because the current offset guard is the only boundary. Metro parses committed assets during `expo export`, before image scanning. Remove or re-encode the file — do not rename it, image-size ignores the extension. Context: knowledge/practice/security-baseline.md",
  );
});
