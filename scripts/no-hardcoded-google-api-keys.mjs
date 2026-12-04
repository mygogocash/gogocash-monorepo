// The one definition of the hard-coded Google API key check (#7352).
//
// No non-test source file under apps/<app>/src or apps/<app>/lib may hold a
// Google API key. The check used to live in the admin Vitest suite
// (apps/admin/src/lib/noHardcodedFirebaseSecrets.test.ts), so it ran only when
// CI's admin-test job ran, and a key added by a customer-app PR failed the next
// admin PR instead. scripts/no-hardcoded-google-api-keys.test.mjs now runs it
// from `npm run test:dependency-hygiene`, which CI's repo-wide job and the local
// pre-push hook run on every change.
//
// gitleaks' gogocash-google-api-key rule in .gitleaks.toml uses the same
// pattern, and scripts/gitleaks-baseline.test.mjs keeps the two equal. This
// walk still covers what gitleaks does not: it has no placeholder-word
// exemption (`dummy`, `placeholder`, ...), and it reads the __tests__
// directories and the app files that .gitleaks.toml skips by path.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const GOOGLE_API_KEY_PATTERN = String.raw`\bAIzaSy[A-Za-z0-9_-]{20,}\b`;

const SOURCE_DIR_NAMES = ["src", "lib"];
const SKIPPED_DIR_NAMES = new Set(["node_modules", ".next", "dist"]);
const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|js|jsx|mjs)$/;

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// A missing folder holds no source; any other read error fails the check.
function readDir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort(byName);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
}

function collectSourceFiles(dir, files) {
  for (const entry of readDir(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIR_NAMES.has(entry.name)) collectSourceFiles(path, files);
    } else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) {
      files.push(path);
    }
  }
  return files;
}

/**
 * Lists every line under apps/<app>/src and apps/<app>/lib that holds a
 * Google API key, as { file, line } with file relative to repoRoot in POSIX
 * form, sorted by file and then line. The key itself is never returned, so a
 * finding can be printed without leaking it.
 */
export function findHardcodedGoogleApiKeys(repoRoot) {
  const pattern = new RegExp(GOOGLE_API_KEY_PATTERN);
  const findings = [];
  for (const app of readDir(join(repoRoot, "apps"))) {
    if (!app.isDirectory()) continue;
    for (const dirName of SOURCE_DIR_NAMES) {
      const files = collectSourceFiles(join(repoRoot, "apps", app.name, dirName), []);
      for (const file of files) {
        const name = relative(repoRoot, file).split(sep).join("/");
        readFileSync(file, "utf8")
          .split("\n")
          .forEach((text, index) => {
            if (pattern.test(text)) findings.push({ file: name, line: index + 1 });
          });
      }
    }
  }
  return findings.sort((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line,
  );
}
