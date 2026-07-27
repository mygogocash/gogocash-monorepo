import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, "scripts/check-legal-placeholders.sh");

function run(args) {
  return spawnSync("sh", [script, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

const dir = mkdtempSync(join(tmpdir(), "legal-ph-"));
try {
  const cleanApp = join(dir, "apps-clean.ts");
  const dirtyApp = join(dir, "apps-dirty.ts");
  const draftDoc = join(dir, "docs-draft.md");
  writeFileSync(cleanApp, "export const ok = true;\n");
  writeFileSync(dirtyApp, "const x = '‹‹CONFIRM››';\n");
  writeFileSync(draftDoc, "‹‹still ok in docs››\n");

  // The script only scans paths under apps/ or packages/ by basename prefix.
  // Simulate by writing into a temp tree under the repo with those prefixes.
  const appsClean = join(root, "apps/.tmp-legal-ph-clean.ts");
  const appsDirty = join(root, "apps/.tmp-legal-ph-dirty.ts");
  const docsDraft = join(root, "docs/legal/thai-alignment/drafts/.tmp-legal-ph.md");
  writeFileSync(appsClean, "export const ok = true;\n");
  writeFileSync(appsDirty, "const x = '‹‹CONFIRM››';\n");
  writeFileSync(docsDraft, "‹‹counsel draft››\n");

  try {
    const clean = run(["--paths", "apps/.tmp-legal-ph-clean.ts"]);
    assert.equal(clean.status, 0, clean.stderr);

    const dirty = run(["--paths", "apps/.tmp-legal-ph-dirty.ts"]);
    assert.equal(dirty.status, 1, "apps path with ‹‹ must fail");
    assert.match(dirty.stderr, /BLOCKED/);

    const exempt = run(["--paths", "docs/legal/thai-alignment/drafts/.tmp-legal-ph.md"]);
    assert.equal(exempt.status, 0, "docs/legal drafts must be exempt");
  } finally {
    rmSync(appsClean, { force: true });
    rmSync(appsDirty, { force: true });
    rmSync(docsDraft, { force: true });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log("check-legal-placeholders.test.mjs: ok");
