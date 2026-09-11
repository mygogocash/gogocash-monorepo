// Contract for check-hidden-code.mjs (#2583 follow-up).
//
// Written after ~8.4KB of obfuscated JavaScript shipped twice in
// apps/admin/postcss.config.js, appended to the end of the closing `};` line
// behind a run of spaces so that no diff view or review ever showed it. A
// PostCSS config is executed by node on every admin build, so the payload ran
// locally, in CI, and in the Docker image.
//
// The gate guards two shapes, deliberately narrow so it stays at zero
// findings on a clean tree: oversized lines in files node executes as config,
// and code hidden to the right of a long run of spaces anywhere in the tree.
//
// Every test runs the real script against a throwaway git repo, because the
// behavior under test IS the git boundary: only tracked files can ship.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(
  new URL("./check-hidden-code.mjs", import.meta.url),
);

function repo() {
  const root = mkdtempSync(join(tmpdir(), "hidden-code-"));
  execFileSync("git", [
    "-c",
    "init.defaultBranch=main",
    "init",
    "--quiet",
    root,
  ]);
  return root;
}

function write(root, relative, contents) {
  const full = join(root, relative);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, contents);
  return full;
}

function track(root, ...paths) {
  execFileSync("git", ["-C", root, "add", "--", ...paths]);
}

function runChecker(root) {
  return spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
}

const CLEAN_POSTCSS = `module.exports = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};
`;

/** The real attack shape: payload appended to the closing line behind spaces. */
const CONCEALED_PAYLOAD = `module.exports = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};${" ".repeat(40)}var _$_6758=(function(n,c){${"a".repeat(4000)}})();
`;

test("check-hidden-code > given a clean postcss config > then the gate passes", () => {
  const root = repo();
  try {
    write(root, "apps/admin/postcss.config.js", CLEAN_POSTCSS);
    track(root, "apps/admin/postcss.config.js");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-hidden-code > given a payload hidden past a run of spaces > then the gate fails and names the file", () => {
  const root = repo();
  try {
    write(root, "apps/admin/postcss.config.js", CONCEALED_PAYLOAD);
    track(root, "apps/admin/postcss.config.js");

    const result = runChecker(root);

    assert.equal(result.status, 1);
    assert.match(result.stdout, /apps\/admin\/postcss\.config\.js/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-hidden-code > given an oversized single line in an executed config > then the gate fails even with no space run", () => {
  const root = repo();
  try {
    write(root, "vite.config.ts", `export default {};${"x".repeat(900)}\n`);
    track(root, "vite.config.ts");

    const result = runChecker(root);

    assert.equal(result.status, 1);
    assert.match(result.stdout, /vite\.config\.ts/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-hidden-code > given a long line in ordinary source, not a config > then the gate passes", () => {
  const root = repo();
  try {
    write(
      root,
      "apps/app/src/legal/privacyNoticeMarkdown.ts",
      `export const notice = \`${"word ".repeat(30000)}\`;\n`,
    );
    track(root, "apps/app/src/legal/privacyNoticeMarkdown.ts");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-hidden-code > given indentation, not concealment > then the gate passes", () => {
  const root = repo();
  try {
    write(
      root,
      "src/deep.ts",
      `${" ".repeat(40)}const value = "${"y".repeat(400)}";\n`,
    );
    track(root, "src/deep.ts");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-hidden-code > given the payload in an untracked file > then the gate passes, because untracked cannot ship", () => {
  const root = repo();
  try {
    write(root, "postcss.config.js", CONCEALED_PAYLOAD);

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-hidden-code > given a padded markdown table > then the gate passes, because prose does not run", () => {
  const root = repo();
  try {
    const cell = `| ${"Component".padEnd(90)} | ${"Purpose".padEnd(150)} |`;
    write(root, "docs/RUNBOOK.md", `# Runbook\n\n${cell}\n${cell}\n`);
    track(root, "docs/RUNBOOK.md");

    const result = runChecker(root);

    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
