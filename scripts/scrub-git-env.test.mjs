// A test or gate that spawns git must not inherit GIT_DIR. git init under
// that variable rewrites the repository it names and can set core.worktree
// on the shared clone. These tests pin the scrub and a static scan so a
// later spawn cannot drop it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// These spawns read the index git is about to commit, or the file is
// founder-locked. Stripping GIT_INDEX_FILE would check the wrong index.
// risk-tier.mjs is not edited in this PR.
export const ALLOW_LIST = {
  "scripts/check-hidden-code.mjs":
    "pre-commit --staged passes GIT_INDEX_FILE so the scan sees the index about to be committed",
  "scripts/check-conflict-markers.mjs":
    "pre-commit git diff --cached uses GIT_INDEX_FILE for the same partial-commit index",
  "scripts/risk-tier.mjs":
    "founder-locked; git diff --name-only classifies the push and does not init a fixture",
};

const GATE_SCRIPTS = [
  "scripts/setup-git-hooks.mjs",
  "scripts/release-readiness.mjs",
  "scripts/promote-status.mjs",
  "scripts/pr-size.mjs",
  "scripts/check-markdown-links.mjs",
  "scripts/railway-config-drift.mjs",
  "scripts/agent-hooks/guard-bash.mjs",
  "scripts/design-tokens/audit.mjs",
  "apps/admin/scripts/check-design-set.mjs",
  "scripts/mutation-changed.mjs",
  "scripts/ci/touched-areas.mjs",
  "scripts/ci/mongo-specs.mjs",
  "apps/api/src/audit/script-inventory.ts",
];

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  ".next",
  "coverage",
  "build",
  ".expo",
  "ios",
  "android",
  "Pods",
  ".depot",
]);

const CALL_NAMES = ["execFileSync", "execSync", "spawnSync", "execa", "spawn", "exec"];
const KEYWORDS = new Set([
  "if", "else", "return", "function", "const", "let", "var", "new", "await", "async",
  "of", "in", "true", "false", "null", "undefined", "typeof", "instanceof", "void",
  "this", "class", "extends", "import", "export", "from", "default", "case", "break",
  "continue", "throw", "try", "catch", "finally", "do", "while", "for", "switch",
  "with", "yield", "static", "get", "set",
]);

function isIdentStart(char) {
  return /[A-Za-z_$]/.test(char);
}

function isIdentPart(char) {
  return /[\w$]/.test(char);
}

function boundaryBefore(source, index) {
  if (index === 0) return true;
  const prev = source[index - 1];
  // `...name` is an identifier. `obj.name` is not.
  if (prev === "." && source[index - 2] === ".") return true;
  return !isIdentPart(prev) && prev !== "." && prev !== "$";
}

function skipSpaces(source, index) {
  while (index < source.length && /[ \t\r\n]/.test(source[index])) index += 1;
  return index;
}

function skipGeneric(source, index) {
  if (source[index] !== "<") return index;
  let depth = 0;
  for (let i = index; i < source.length; i += 1) {
    if (source[i] === "<") depth += 1;
    else if (source[i] === ">") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return index;
}

function matchName(source, index) {
  for (const name of CALL_NAMES) {
    if (!source.startsWith(name, index)) continue;
    if (!boundaryBefore(source, index)) continue;
    if (isIdentPart(source[index + name.length] ?? "")) continue;
    return name;
  }
  return "";
}

// A regex or a template that contains a quote used to leave the scanner
// inside a string, so a later git spawn was invisible. Mask comments,
// strings, template text, and regex literals first. Interpolation stays code.
function codeMask(source) {
  const mask = new Uint8Array(source.length);
  const stack = [{ type: "code", depth: 0 }];
  let i = 0;
  while (i < source.length) {
    const frame = stack[stack.length - 1];
    const char = source[i];
    const next = source[i + 1];
    if (frame.type === "line") {
      if (char === "\n") stack.pop();
      i += 1;
      continue;
    }
    if (frame.type === "block") {
      if (char === "*" && next === "/") {
        stack.pop();
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (frame.type === "sq" || frame.type === "dq") {
      if (char === "\\") {
        i += 2;
        continue;
      }
      if (char === (frame.type === "sq" ? "'" : '"')) stack.pop();
      i += 1;
      continue;
    }
    if (frame.type === "bt") {
      if (char === "\\") {
        i += 2;
        continue;
      }
      if (char === "`") {
        stack.pop();
        i += 1;
        continue;
      }
      if (char === "$" && next === "{") {
        stack.push({ type: "code", depth: 0 });
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (frame.type === "regex") {
      if (char === "\\") {
        i += 2;
        continue;
      }
      if (char === "[") {
        stack.push({ type: "class" });
        i += 1;
        continue;
      }
      if (char === "/") {
        stack.pop();
        i += 1;
        while (i < source.length && /[dgimsuyv]/i.test(source[i])) i += 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (frame.type === "class") {
      if (char === "\\") {
        i += 2;
        continue;
      }
      if (char === "]") stack.pop();
      i += 1;
      continue;
    }
    mask[i] = 1;
    if (char === "/" && next === "/") {
      stack.push({ type: "line" });
      i += 2;
      continue;
    }
    if (char === "/" && next === "*") {
      stack.push({ type: "block" });
      i += 2;
      continue;
    }
    if (char === "'") {
      mask[i] = 0;
      stack.push({ type: "sq" });
      i += 1;
      continue;
    }
    if (char === '"') {
      mask[i] = 0;
      stack.push({ type: "dq" });
      i += 1;
      continue;
    }
    if (char === "`") {
      mask[i] = 0;
      stack.push({ type: "bt" });
      i += 1;
      continue;
    }
    if (char === "/" && regexAllowed(source, mask, i)) {
      mask[i] = 0;
      stack.push({ type: "regex" });
      i += 1;
      continue;
    }
    if (char === "{") frame.depth += 1;
    else if (char === "}") {
      if (frame.depth > 0) frame.depth -= 1;
      else if (stack.length > 1 && stack[stack.length - 2].type === "bt") stack.pop();
    }
    i += 1;
  }
  return mask;
}

function regexAllowed(source, mask, index) {
  let j = index - 1;
  while (j >= 0) {
    if (mask[j] && !/\s/.test(source[j])) break;
    j -= 1;
  }
  if (j < 0) return true;
  const char = source[j];
  if ("([{=,:;!?&|~^%*+->".includes(char)) return true;
  if (!isIdentPart(char)) return false;
  let k = j;
  while (k >= 0 && mask[k] && isIdentPart(source[k])) k -= 1;
  const word = source.slice(k + 1, j + 1);
  return /^(return|throw|case|void|typeof|delete|await|yield|in|of|do|else|new)$/.test(word);
}

function matchParen(source, openIndex, mask) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    if (mask && !mask[i]) continue;
    if (source[i] === "(") depth += 1;
    else if (source[i] === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return source.length - 1;
}

function readString(source, index) {
  const quote = source[index];
  if (quote !== "'" && quote !== '"' && quote !== "`") return null;
  let value = "";
  for (let i = index + 1; i < source.length; i += 1) {
    if (source[i] === "\\") {
      value += source[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (quote === "`" && source[i] === "$" && source[i + 1] === "{") return null;
    if (source[i] === quote) return { value, end: i + 1 };
    value += source[i];
  }
  return null;
}

function firstArgIsGit(source, openIndex, closeIndex) {
  let index = skipSpaces(source, openIndex + 1);
  if (source.startsWith("//", index)) return false;
  const literal = readString(source, index);
  if (!literal || literal.end > closeIndex) return false;
  return literal.value === "git";
}

function findGitCalls(source, mask) {
  const calls = [];
  for (let i = 0; i < source.length; i += 1) {
    if (!mask[i]) continue;
    const name = matchName(source, i);
    if (!name) continue;
    let cursor = skipSpaces(source, i + name.length);
    if (source[cursor] === "<") cursor = skipSpaces(source, skipGeneric(source, cursor));
    if (source[cursor] !== "(") continue;
    const close = matchParen(source, cursor, mask);
    if (firstArgIsGit(source, cursor, close)) {
      calls.push({
        nameAt: i,
        open: cursor,
        close,
        line: source.slice(0, i).split("\n").length,
      });
    }
    i += name.length - 1;
  }
  return calls;
}

function valueIdentifiers(source, start, end, mask) {
  const names = [];
  for (let i = start; i < end; i += 1) {
    if (!mask[i] || !isIdentStart(source[i]) || !boundaryBefore(source, i)) continue;
    let j = i + 1;
    while (j < end && isIdentPart(source[j])) j += 1;
    const name = source.slice(i, j);
    const after = skipSpaces(source, j);
    const prev = source[i - 1];
    if (after < end && source[after] === ":") {
      i = j - 1;
      continue;
    }
    // `obj.name` is a property. `...name` is a value; the dot before it is the spread.
    if (prev === "." && source[i - 2] !== ".") {
      i = j - 1;
      continue;
    }
    if (!KEYWORDS.has(name)) names.push(name);
    i = j - 1;
  }
  return names;
}

function readExpr(source, start, mask) {
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    if (!mask[i]) continue;
    const char = source[i];
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if (char === ")" || char === "]" || char === "}") depth = Math.max(0, depth - 1);
    else if ((char === ";" || char === "\n") && depth === 0) return source.slice(start, i);
  }
  return source.slice(start);
}

function matchBrace(source, openIndex, mask) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    if (mask && !mask[i]) continue;
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return source.length - 1;
}

function bindingBody(source, name, before, mask) {
  const head = source.slice(0, before);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `(?:function\\s+${escaped}\\s*\\([^)]*\\)\\s*(?::[^{;]+)?\\s*\\{|(?:const|let|var)\\s+${escaped}\\s*=)`,
    "g",
  );
  let last = null;
  for (let match = re.exec(head); match; match = re.exec(head)) last = match;
  let body = "";
  if (last) {
    if (last[0].trimEnd().endsWith("{")) {
      const open = last.index + last[0].length - 1;
      body = source.slice(open, matchBrace(source, open, mask) + 1);
    } else {
      const eq = source.indexOf("=", last.index);
      body = readExpr(source, eq + 1, mask);
    }
  }
  const importRe = /import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g;
  for (let match = importRe.exec(head); match; match = importRe.exec(head)) {
    if (!match[2].includes("scrub-git-env")) continue;
    for (const spec of match[1].split(",")) {
      const parts = spec.trim().split(/\s+as\s+/);
      const local = (parts[1] || parts[0]).trim();
      if (local === name) body += match[0];
    }
  }
  return body;
}

function isAllowed(filePath) {
  const norm = String(filePath).replaceAll("\\", "/");
  return Object.keys(ALLOW_LIST).some((key) => norm === key || norm.endsWith(`/${key}`));
}

// A spread of the scrubbed object does not delete a key already set beside it.
// Reject GIT_DIR, and a spread of process.env, when either is written after
// scrubGitEnv() in the same object. Passing that object back through
// scrubGitEnv() is still clean: the call strips GIT_* again. GIT_AUTHOR_*,
// GIT_COMMITTER_*, GIT_CONFIG_* and GIT_TERMINAL_PROMPT stay allowed.
function reintroducesUnsafeGitEnv(text) {
  const mask = codeMask(text);
  const callRe = /scrubGitEnv\s*\(/g;
  let match;
  while ((match = callRe.exec(text))) {
    if (!mask[match.index]) continue;
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let i = open; i < text.length; i += 1) {
      if (!mask[i]) continue;
      if (text[i] === "(") depth += 1;
      else if (text[i] === ")") {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close < 0) continue;
    let brace = 0;
    let end = text.length;
    for (let i = close + 1; i < text.length; i += 1) {
      if (!mask[i]) continue;
      const char = text[i];
      if (char === "{" || char === "(" || char === "[") brace += 1;
      else if (char === "}" || char === ")" || char === "]") {
        brace -= 1;
        if (brace < 0) {
          end = i;
          break;
        }
      } else if (char === ";" && brace === 0) {
        end = i;
        break;
      }
    }
    let visible = "";
    for (let i = close + 1; i < end; i += 1) if (mask[i]) visible += text[i];
    if (/\bGIT_DIR\b/.test(visible) || /\.\.\.\s*process\.env\b/.test(visible)) return true;
  }
  return false;
}

function callGuarded(source, call, mask) {
  if (!source.includes("scrub-git-env")) return false;
  const callText = source.slice(call.nameAt, call.close + 1);
  if (reintroducesUnsafeGitEnv(callText)) return false;
  if (callText.includes("scrubGitEnv")) return true;
  for (const name of valueIdentifiers(source, call.open + 1, call.close, mask)) {
    const body = bindingBody(source, name, call.nameAt, mask);
    if (!body.includes("scrubGitEnv") || reintroducesUnsafeGitEnv(body)) continue;
    return true;
  }
  return false;
}

export function gitSpawnsMissingHelper(source, filePath = "<fixture>") {
  if (isAllowed(filePath)) return [];
  const mask = codeMask(source);
  const violations = [];
  for (const call of findGitCalls(source, mask)) {
    if (callGuarded(source, call, mask)) continue;
    violations.push(`${filePath}:${call.line}`);
  }
  if (
    /from\s+['"]simple-git['"]|require\(\s*['"]simple-git['"]\s*\)/.test(source) &&
    !source.includes("scrub-git-env")
  ) {
    violations.push(`${filePath}:1`);
  }
  return violations;
}

function isTestFile(rel) {
  if (
    rel.startsWith("apps/") &&
    (rel.endsWith(".spec.ts") ||
      rel.endsWith(".e2e-spec.ts") ||
      rel.endsWith(".test.ts") ||
      rel.endsWith(".test.tsx"))
  ) {
    return true;
  }
  return rel.startsWith("scripts/") && (rel.endsWith(".test.mjs") || rel.endsWith(".test.ts"));
}

function collectTests(dir, acc, root) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectTests(full, acc, root);
    else if (entry.isFile() && isTestFile(relative(root, full).split(sep).join("/"))) acc.push(full);
  }
  return acc;
}

function importSpecs(source) {
  const specs = [];
  const re = /(?:from\s*|import\s*\(\s*|new\s+URL\(\s*)['"](\.[^'"]+)['"]/g;
  for (let match = re.exec(source); match; match = re.exec(source)) specs.push(match[1]);
  return specs;
}

function resolveImport(fromFile, spec, root) {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), spec);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mjs`,
    `${base}.js`,
    `${base}.cjs`,
    `${base}.mts`,
    join(base, "index.ts"),
    join(base, "index.mjs"),
    join(base, "index.js"),
  ];
  for (const candidate of candidates) {
    if (!candidate.startsWith(root)) continue;
    if (candidate.includes(`${sep}node_modules${sep}`)) continue;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export function unguardedGitSpawns(root) {
  const queue = collectTests(root, [], root);
  for (const rel of GATE_SCRIPTS) queue.push(resolve(root, rel));
  const seen = new Set();
  const violations = [];
  while (queue.length > 0) {
    const file = queue.pop();
    if (!file || seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    const rel = relative(root, file).split(sep).join("/");
    violations.push(...gitSpawnsMissingHelper(source, rel));
    for (const spec of importSpecs(source)) {
      const resolved = resolveImport(file, spec, root);
      if (resolved) queue.push(resolved);
    }
  }
  return violations.sort();
}

const CARD_DELIVERY_TEST_DIR = ".claude/skills/gogocash-card-delivery/scripts/tests";
const UNSET_LOCAL_GIT_ENV = 'for v in $(git rev-parse --local-env-vars); do unset "$v"; done';

function shellRunsGit(text) {
  for (const line of text.split("\n")) {
    const hash = line.indexOf("#");
    const code = (hash === -1 ? line : line.slice(0, hash)).trim();
    if (code.includes("git rev-parse --local-env-vars")) continue;
    if (/(^|[\s;&|(`])git(\s|$)/.test(code)) return true;
  }
  return false;
}

export function shellTestsMissingGitEnvUnset(root) {
  const dir = join(root, CARD_DELIVERY_TEST_DIR);
  if (!existsSync(dir)) return [];
  const violations = [];
  for (const name of readdirSync(dir)) {
    if (!name.startsWith("test-") || !name.endsWith(".sh")) continue;
    const text = readFileSync(join(dir, name), "utf8");
    if (!shellRunsGit(text)) continue;
    if (!text.includes(UNSET_LOCAL_GIT_ENV)) violations.push(`${CARD_DELIVERY_TEST_DIR}/${name}`);
  }
  return violations.sort();
}

test("scrubGitEnv drops every GIT_ key and keeps the rest", () => {
  const cleaned = scrubGitEnv({
    PATH: "/bin",
    HOME: "/home/fixture",
    GIT_DIR: "/sentinel/.git",
    GIT_WORK_TREE: "/sentinel",
    GIT_AUTHOR_NAME: "kept-out",
  });
  assert.equal(cleaned.PATH, "/bin");
  assert.equal(cleaned.HOME, "/home/fixture");
  assert.equal(Object.hasOwn(cleaned, "GIT_DIR"), false);
  assert.equal(Object.hasOwn(cleaned, "GIT_WORK_TREE"), false);
  assert.equal(Object.hasOwn(cleaned, "GIT_AUTHOR_NAME"), false);
});

test("git init through the helper leaves the sentinel config unchanged", () => {
  const root = mkdtempSync(join(tmpdir(), "scrub-git-env-"));
  const main = join(root, "main");
  const linked = join(root, "linked");
  const victim = join(root, "victim");
  const identity = {
    ...scrubGitEnv(),
    GIT_AUTHOR_NAME: "Scrub Test",
    GIT_AUTHOR_EMAIL: "scrub@test.invalid",
    GIT_COMMITTER_NAME: "Scrub Test",
    GIT_COMMITTER_EMAIL: "scrub@test.invalid",
  };
  try {
    execFileSync("git", ["init", "--quiet", "-b", "main", main], { env: scrubGitEnv() });
    execFileSync("git", ["-C", main, "commit", "--allow-empty", "-q", "-m", "base"], {
      env: identity,
    });
    execFileSync("git", ["-C", main, "worktree", "add", "--quiet", linked, "HEAD"], {
      env: scrubGitEnv(),
    });
    const gitDir = execFileSync("git", ["-C", linked, "rev-parse", "--absolute-git-dir"], {
      encoding: "utf8",
      env: scrubGitEnv(),
    }).trim();
    const common = execFileSync("git", ["-C", linked, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      env: scrubGitEnv(),
    }).trim();
    const configPath = join(common.startsWith("/") ? common : join(gitDir, common), "config");
    const before = readFileSync(configPath);
    const poisoned = { ...scrubGitEnv(), GIT_DIR: gitDir };
    execFileSync("git", ["init", "--quiet", victim], { env: scrubGitEnv(poisoned) });
    assert.deepEqual(readFileSync(configPath), before);
    assert.equal(existsSync(join(victim, ".git")), true);
    const worktree = spawnSync(
      "git",
      ["config", "--file", configPath, "--get", "core.worktree"],
      { encoding: "utf8", env: scrubGitEnv() },
    );
    assert.notEqual(worktree.status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a git spawn without the helper is a violation", () => {
  const bad = "import { spawnSync } from 'node:child_process';\nspawnSync('git', ['status']);\n";
  assert.deepEqual(gitSpawnsMissingHelper(bad), ["<fixture>:2"]);
});

test("a git spawn that passes scrubGitEnv is clean", () => {
  const good = [
    "import { scrubGitEnv } from './lib/scrub-git-env.mjs';",
    "import { spawnSync } from 'node:child_process';",
    "spawnSync('git', ['status'], { env: scrubGitEnv() });",
    "",
  ].join("\n");
  assert.deepEqual(gitSpawnsMissingHelper(good), []);
});

test("a local function named scrubGitEnv does not count", () => {
  const local = [
    "function scrubGitEnv() { return process.env; }",
    "spawnSync('git', ['status'], { env: scrubGitEnv() });",
    "",
  ].join("\n");
  assert.equal(gitSpawnsMissingHelper(local).length, 1);
});

test("a one-level wrapper that returns scrubGitEnv counts", () => {
  const wrapped = [
    "import { scrubGitEnv } from './lib/scrub-git-env.mjs';",
    "function gitSafeEnv() { return scrubGitEnv(); }",
    "spawnSync('git', ['status'], { env: gitSafeEnv() });",
    "",
  ].join("\n");
  assert.deepEqual(gitSpawnsMissingHelper(wrapped), []);
});

test("a typed one-level wrapper that returns scrubGitEnv counts", () => {
  const wrapped = [
    "import { scrubGitEnv } from './lib/scrub-git-env.mjs';",
    "function gitSafeEnv(): NodeJS.ProcessEnv { return scrubGitEnv(); }",
    "spawnSync('git', ['status'], { env: gitSafeEnv() });",
    "",
  ].join("\n");
  assert.deepEqual(gitSpawnsMissingHelper(wrapped), []);
});

test("a spread of a scrubbed binding counts", () => {
  const wrapped = [
    "import { scrubGitEnv } from './lib/scrub-git-env.mjs';",
    "function isolatedGitEnv(env = process.env) { return scrubGitEnv(env); }",
    "const env = scrubGitEnv();",
    "execFileSync('git', ['status'], { env: { ...isolatedGitEnv(), GIT_AUTHOR_NAME: 't' } });",
    "spawnSync('git', ['status'], { env: { ...env, PATH: '/bin' } });",
    "",
  ].join("\n");
  assert.deepEqual(gitSpawnsMissingHelper(wrapped), []);
});

test("a spread of process.env does not count", () => {
  const source = [
    "import { scrubGitEnv } from './lib/scrub-git-env.mjs';",
    "spawnSync('git', ['status'], { env: { ...process.env } });",
    "",
  ].join("\n");
  assert.deepEqual(gitSpawnsMissingHelper(source), ["<fixture>:2"]);
});

test("a binding or an object that adds GIT_DIR back is a violation", () => {
  const source = [
    "import { scrubGitEnv } from './lib/scrub-git-env.mjs';",
    "const poisoned = { ...scrubGitEnv(), GIT_DIR };",
    "spawnSync('git', ['init', 'victim'], { env: poisoned });",
    "spawnSync('git', ['init', 'victim'], { env: { ...scrubGitEnv(), GIT_DIR } });",
    "",
  ].join("\n");
  assert.deepEqual(gitSpawnsMissingHelper(source), ["<fixture>:3", "<fixture>:4"]);
});

test("a spread of process.env after scrubGitEnv is a violation", () => {
  const source = [
    "import { scrubGitEnv } from './lib/scrub-git-env.mjs';",
    "spawnSync('git', ['status'], { env: { ...scrubGitEnv(), ...process.env } });",
    "",
  ].join("\n");
  assert.deepEqual(gitSpawnsMissingHelper(source), ["<fixture>:2"]);
});

test("scrubGitEnv of a poisoned object, and a later safe git key, stay clean", () => {
  const source = [
    "import { scrubGitEnv } from './lib/scrub-git-env.mjs';",
    "const poisoned = { ...scrubGitEnv(), GIT_DIR };",
    "execFileSync('git', ['init', 'victim'], { env: scrubGitEnv(poisoned) });",
    "execFileSync('git', ['status'], { env: { ...scrubGitEnv(), GIT_TERMINAL_PROMPT: '0' } });",
    "execFileSync('git', ['status'], { env: { ...scrubGitEnv(), GIT_AUTHOR_NAME: 't', GIT_CONFIG_GLOBAL: '/dev/null' } });",
    "",
  ].join("\n");
  assert.deepEqual(gitSpawnsMissingHelper(source), []);
});

test("unguardedGitSpawns reports a path relative to the root it is given", () => {
  const root = mkdtempSync(join(tmpdir(), "scrub-walk-root-"));
  const scriptsDir = join(root, "scripts");
  mkdirSync(scriptsDir);
  writeFileSync(join(scriptsDir, "bad.test.mjs"), "spawnSync('git', ['status']);\n");
  try {
    assert.deepEqual(unguardedGitSpawns(root), ["scripts/bad.test.mjs:1"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a card-delivery shell test that runs git must unset local git env vars", () => {
  const root = mkdtempSync(join(tmpdir(), "scrub-shell-"));
  const dir = join(root, CARD_DELIVERY_TEST_DIR);
  mkdirSync(dir, { recursive: true });
  const rel = `${CARD_DELIVERY_TEST_DIR}/test-bad.sh`;
  try {
    writeFileSync(join(dir, "test-bad.sh"), "#!/usr/bin/env bash\ngit init -q\n");
    assert.deepEqual(shellTestsMissingGitEnvUnset(root), [rel]);
    writeFileSync(join(dir, "test-bad.sh"), `#!/usr/bin/env bash\n${UNSET_LOCAL_GIT_ENV}\ngit init -q\n`);
    writeFileSync(join(dir, "test-quiet.sh"), "#!/usr/bin/env bash\n# git init stays a comment\necho ok\n");
    assert.deepEqual(shellTestsMissingGitEnvUnset(root), []);
    assert.deepEqual(shellTestsMissingGitEnvUnset(repoRoot), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("promote-status sets GIT_TERMINAL_PROMPT after the scrub", () => {
  const source = readFileSync(join(repoRoot, "scripts/promote-status.mjs"), "utf8");
  assert.match(source, /env:\s*\{\s*\.\.\.scrubGitEnv\(\),\s*GIT_TERMINAL_PROMPT:\s*["']0["']\s*\}/);
});

test("prove merge scripts scrub the env when the command is git", () => {
  for (const rel of [
    "apps/api/scripts/prove-inventory-merge.mjs",
    "apps/api/scripts/prove-mongo-inventory-merge.mjs",
  ]) {
    const source = readFileSync(join(repoRoot, rel), "utf8");
    assert.match(source, /from ['"].*scrub-git-env\.mjs['"]/);
    assert.match(source, /cmd === ['"]git['"][\s\S]*scrubGitEnv\(\)/);
  }
});

test("gitleaks is not a git binary spawn", () => {
  const source = 'spawnSync("gitleaks", ["git", "detect"], { encoding: "utf8" });\n';
  assert.deepEqual(gitSpawnsMissingHelper(source), []);
});

test("a multiline execFileSync of git is seen", () => {
  const source = "execFileSync(\n  'git',\n  ['status'],\n);\n";
  assert.deepEqual(gitSpawnsMissingHelper(source), ["<fixture>:1"]);
});

test("a regex quote does not hide a later git spawn", () => {
  const source = "const path = /^ {14}- '([^']+)'\\s*$/;\nspawnSync('git', ['status']);\n";
  assert.deepEqual(gitSpawnsMissingHelper(source), ["<fixture>:2"]);
});

test("a nested template does not hide a later git spawn", () => {
  const source = "function code(text) { return `\\`${String(text).replaceAll('`', \"'\")}\\``; }\nspawnSync('git', ['status']);\n";
  assert.deepEqual(gitSpawnsMissingHelper(source), ["<fixture>:2"]);
});

test("a git spawn in a comment or a template string is not a call", () => {
  const source = "// spawnSync('git', ['status'])\nconst s = `spawnSync('git', ['status'])`;\n";
  assert.deepEqual(gitSpawnsMissingHelper(source), []);
});

test("allow-list entries each carry a reason", () => {
  for (const [file, reason] of Object.entries(ALLOW_LIST)) {
    assert.equal(file.length > 0, true);
    assert.equal(typeof reason, "string");
    assert.equal(reason.length > 0, true);
  }
});

test("tests and gates that spawn git pass scrubGitEnv", () => {
  assert.deepEqual(unguardedGitSpawns(repoRoot), []);
});
