# AI Context Stack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give GoGoCash agents a single, validated, machine-readable knowledge base (OKF v0.1) that generates `AGENTS.md` and is selectively exposed to third-party agents over the existing MCP server.

**Architecture:** A `knowledge/` directory of OKF markdown concepts is the sole source of truth. Zero-dependency Node scripts in `scripts/knowledge/` validate it and render `AGENTS.md` from it. The `.githooks/pre-push` gate fails on drift. `packages/gototrack-mcp` gains MCP Resources that expose *only* concepts tagged `audience:public`, behind an env flag defaulting to off.

**Tech Stack:** Node ≥24 (ESM `.mjs`, `node:test`), TypeScript 7, npm workspaces + turbo, `@modelcontextprotocol/sdk` ^1.29.0, Zod 4 (handlers) / Zod 3 (advertised schemas).

**Spec:** [`docs/superpowers/specs/2026-07-26-ai-context-stack-design.md`](../specs/2026-07-26-ai-context-stack-design.md)

## Global Constraints

- **No new dependencies, root or workspace.** Frontmatter parsing is hand-rolled and strict. If you reach for `yaml` or `gray-matter`, stop and raise it instead.
- **Node ≥24**, ESM everywhere. Scripts are `.mjs`. Tests use `node:test` + `node:assert/strict`.
- **There is no CI.** `.githooks/pre-push` is the only automated gate. GitHub Actions was retired 2026-07-25.
- **No money-path changes.** Do not modify `activate_cashback`, `client.ts` request logic, or anything under `apps/api/src/gototrack/`.
- **Type vocabulary is fixed:** `Index`, `Entity`, `Policy`, `Flow`, `Environment`, `Surface`, `Runbook`.
- **Audience tags are exactly two:** `audience:public`, `audience:internal`. Default is internal.
- **Commit steps in this plan are pre-authorized** by plan approval. **Pushing is not** — `AGENTS.md` says push only when explicitly asked.
- Run everything from the monorepo root unless a step says otherwise.

---

## File Structure

| File | Responsibility |
|---|---|
| `scripts/knowledge/frontmatter.mjs` | Parse + strictly validate OKF frontmatter. Nothing else. |
| `scripts/knowledge/rules.mjs` | Pure rule checks over parsed frontmatter. Returns error strings. |
| `scripts/knowledge/links.mjs` | Resolve relative markdown links against the filesystem. |
| `scripts/knowledge/tree.mjs` | Walk `knowledge/`, return `{file, data, body}[]` sorted by path. |
| `scripts/knowledge/validate.mjs` | CLI. Composes the above, prints errors, exits 1 on failure. |
| `scripts/knowledge/render.mjs` | Pure: concepts → `AGENTS.md` string. Deterministic. |
| `scripts/knowledge/generate-agents-md.mjs` | CLI. `--check` compares, default writes. |
| `packages/gototrack-mcp/src/agentRoutes.ts` | Single source of truth for the four `/agent/v1/*` paths. |
| `packages/gototrack-mcp/src/resources.ts` | Load + audience-filter OKF concepts for MCP exposure. |
| `.githooks/pre-push` | Add `KNOWLEDGE` and `MCP` path filters. |

---

## Phase 1 — Knowledge tree + structural validator (R2)

### Task 1: Strict frontmatter parser

**Files:**
- Create: `scripts/knowledge/frontmatter.mjs`
- Test: `scripts/knowledge/frontmatter.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces: `parseFrontmatter(source: string, file: string) => { data: Record<string, string|string[]>, body: string }`. Throws `Error` on malformed input.

**Why hand-rolled:** OKF v0.1 defines exactly six fields. A strict parser that *rejects* unknown fields enforces the contract; a general YAML parser would silently accept typos. Zero new supply-chain surface on a money-path monorepo.

- [ ] **Step 1: Write the failing test**

```js
// scripts/knowledge/frontmatter.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseFrontmatter } from './frontmatter.mjs';

describe('parseFrontmatter', () => {
  it('throws when the file has no opening fence', () => {
    assert.throws(
      () => parseFrontmatter('# Just a heading\n', 'a.md'),
      /a\.md: missing YAML frontmatter/,
    );
  });

  it('throws on an unknown field', () => {
    const src = '---\ntype: Policy\nauthor: kunanon\n---\nbody\n';
    assert.throws(() => parseFrontmatter(src, 'b.md'), /unknown frontmatter field "author"/);
  });

  it('parses scalars, arrays, and returns the body', () => {
    const src = '---\ntype: Policy\ntitle: X\ntags: [audience:internal, cashback]\n---\nhello\n';
    const { data, body } = parseFrontmatter(src, 'c.md');
    assert.equal(data.type, 'Policy');
    assert.deepEqual(data.tags, ['audience:internal', 'cashback']);
    assert.equal(body, 'hello\n');
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `node --test scripts/knowledge/frontmatter.test.mjs`
Expected: FAIL — `Cannot find module './frontmatter.mjs'`.

> That is a *setup* failure, not an assertion failure. Create the file as an empty stub exporting nothing, re-run, and confirm you now get `parseFrontmatter is not a function`. Only proceed once the failure is about behaviour.

- [ ] **Step 3: Implement**

```js
// scripts/knowledge/frontmatter.mjs
// Strict OKF v0.1 frontmatter reader. Accepts ONLY the six spec-defined fields
// so a typo fails loudly instead of being silently ignored by a lenient parser.
const FIELDS = new Set(['type', 'title', 'description', 'resource', 'tags', 'timestamp']);

export function parseFrontmatter(source, file) {
  if (!source.startsWith('---\n')) {
    throw new Error(`${file}: missing YAML frontmatter opening fence`);
  }
  const end = source.indexOf('\n---\n', 4);
  if (end === -1) throw new Error(`${file}: unterminated frontmatter`);

  const data = {};
  for (const line of source.slice(4, end).split('\n')) {
    if (line.trim() === '') continue;
    const sep = line.indexOf(':');
    if (sep === -1) throw new Error(`${file}: frontmatter line is not "key: value" — ${line}`);
    const key = line.slice(0, sep).trim();
    if (!FIELDS.has(key)) throw new Error(`${file}: unknown frontmatter field "${key}"`);
    const raw = line.slice(sep + 1).trim();
    data[key] = raw.startsWith('[')
      ? raw.slice(1, -1).split(',').map((v) => v.trim()).filter(Boolean)
      : raw;
  }
  return { data, body: source.slice(end + 5) };
}
```

- [ ] **Step 4: Run and confirm pass**

Run: `node --test scripts/knowledge/frontmatter.test.mjs`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add scripts/knowledge/frontmatter.mjs scripts/knowledge/frontmatter.test.mjs
git commit -m "feat(knowledge): add strict OKF frontmatter parser"
```

---

### Task 2: Concept rule checks

**Files:**
- Create: `scripts/knowledge/rules.mjs`
- Test: `scripts/knowledge/rules.test.mjs`

**Interfaces:**
- Consumes: the `data` object from `parseFrontmatter`.
- Produces: `checkConcept(file: string, data: object) => string[]` — an array of human-readable error strings, empty when valid. Also exports `TYPES: Set<string>` and `AUDIENCES: Set<string>`.

- [ ] **Step 1: Write the failing test**

```js
// scripts/knowledge/rules.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkConcept } from './rules.mjs';

const valid = { type: 'Policy', tags: ['audience:internal', 'cashback'] };

describe('checkConcept', () => {
  it('accepts a valid concept', () => {
    assert.deepEqual(checkConcept('a.md', valid), []);
  });

  it('rejects a missing type', () => {
    const errors = checkConcept('a.md', { tags: ['audience:internal'] });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /missing required field "type"/);
  });

  it('rejects a type outside the vocabulary', () => {
    const errors = checkConcept('a.md', { ...valid, type: 'Widget' });
    assert.match(errors[0], /unknown type "Widget"/);
  });

  it('rejects zero audience tags', () => {
    const errors = checkConcept('a.md', { type: 'Policy', tags: ['cashback'] });
    assert.match(errors[0], /exactly one audience: tag, found 0/);
  });

  it('rejects two audience tags', () => {
    const errors = checkConcept('a.md', {
      type: 'Policy',
      tags: ['audience:public', 'audience:internal'],
    });
    assert.match(errors[0], /exactly one audience: tag, found 2/);
  });

  it('rejects an unrecognised audience value', () => {
    const errors = checkConcept('a.md', { type: 'Policy', tags: ['audience:partner'] });
    assert.match(errors[0], /invalid audience tag "audience:partner"/);
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `node --test scripts/knowledge/rules.test.mjs`
Expected: FAIL — module not found, then `checkConcept is not a function` after stubbing.

- [ ] **Step 3: Implement**

```js
// scripts/knowledge/rules.mjs
export const TYPES = new Set([
  'Index', 'Entity', 'Policy', 'Flow', 'Environment', 'Surface', 'Runbook',
]);
export const AUDIENCES = new Set(['audience:public', 'audience:internal']);

export function checkConcept(file, data) {
  const errors = [];

  if (!data.type) {
    errors.push(`${file}: missing required field "type"`);
  } else if (!TYPES.has(data.type)) {
    errors.push(`${file}: unknown type "${data.type}" — expected one of ${[...TYPES].join(', ')}`);
  }

  const tags = Array.isArray(data.tags) ? data.tags : [];
  const audience = tags.filter((t) => t.startsWith('audience:'));
  if (audience.length !== 1) {
    errors.push(`${file}: expected exactly one audience: tag, found ${audience.length}`);
  } else if (!AUDIENCES.has(audience[0])) {
    errors.push(`${file}: invalid audience tag "${audience[0]}"`);
  }

  return errors;
}
```

- [ ] **Step 4: Run and confirm pass**

Run: `node --test scripts/knowledge/rules.test.mjs`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add scripts/knowledge/rules.mjs scripts/knowledge/rules.test.mjs
git commit -m "feat(knowledge): add OKF concept rule checks"
```

---

### Task 3: Tree walker, link resolution, and the validate CLI

**Files:**
- Create: `scripts/knowledge/links.mjs`, `scripts/knowledge/tree.mjs`, `scripts/knowledge/validate.mjs`
- Test: `scripts/knowledge/links.test.mjs`
- Modify: root `package.json` — add the `knowledge:validate` script

**Interfaces:**
- Consumes: `parseFrontmatter` (Task 1), `checkConcept` (Task 2).
- Produces:
  - `findRelativeLinks(body: string) => string[]` — relative `.md` targets only; skips `http(s):` and anchors.
  - `readTree(root: string) => Promise<Array<{ file: string, data: object, body: string }>>` — sorted by `file`, paths relative to repo root.
  - `validate.mjs` CLI — prints one error per line, exits `1` if any.

- [ ] **Step 1: Write the failing test**

```js
// scripts/knowledge/links.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findRelativeLinks } from './links.mjs';

describe('findRelativeLinks', () => {
  it('finds relative markdown targets', () => {
    assert.deepEqual(
      findRelativeLinks('see [a](./offer.md) and [b](../ledger/wallet-state.md)'),
      ['./offer.md', '../ledger/wallet-state.md'],
    );
  });

  it('ignores absolute URLs and bare anchors', () => {
    assert.deepEqual(
      findRelativeLinks('[x](https://example.com/a.md) [y](#section)'),
      [],
    );
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `node --test scripts/knowledge/links.test.mjs`
Expected: FAIL on the missing module, then on behaviour once stubbed.

- [ ] **Step 3: Implement all three files**

```js
// scripts/knowledge/links.mjs
const LINK = /\[[^\]]*\]\(([^)]+)\)/g;

export function findRelativeLinks(body) {
  const out = [];
  for (const match of body.matchAll(LINK)) {
    const target = match[1].trim();
    if (target.startsWith('http://') || target.startsWith('https://')) continue;
    if (target.startsWith('#')) continue;
    out.push(target);
  }
  return out;
}
```

```js
// scripts/knowledge/tree.mjs
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseFrontmatter } from './frontmatter.mjs';

export async function readTree(root) {
  const concepts = [];

  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.endsWith('.md')) {
        const rel = path.relative(process.cwd(), full);
        const source = await readFile(full, 'utf8');
        concepts.push({ file: rel, ...parseFrontmatter(source, rel) });
      }
    }
  }

  await walk(root);
  return concepts.sort((a, b) => a.file.localeCompare(b.file));
}
```

```js
// scripts/knowledge/validate.mjs
// Structural validator for the knowledge/ OKF tree. Exits 1 on any error.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { checkConcept } from './rules.mjs';
import { findRelativeLinks } from './links.mjs';
import { readTree } from './tree.mjs';

const ROOT = 'knowledge';
const errors = [];

let concepts;
try {
  concepts = await readTree(ROOT);
} catch (err) {
  console.error(`[knowledge] ${err.message}`);
  process.exit(1);
}

if (concepts.length === 0) {
  console.error(`[knowledge] no concepts found under ${ROOT}/`);
  process.exit(1);
}

for (const { file, data, body } of concepts) {
  errors.push(...checkConcept(file, data));
  for (const target of findRelativeLinks(body)) {
    const resolved = path.resolve(path.dirname(file), target.split('#')[0]);
    if (!existsSync(resolved)) {
      errors.push(`${file}: broken link "${target}"`);
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(`[knowledge] ${error}`);
  console.error(`[knowledge] ${errors.length} error(s) in ${concepts.length} concept(s)`);
  process.exit(1);
}

console.log(`[knowledge] ${concepts.length} concepts OK`);
```

- [ ] **Step 4: Wire the npm script**

In root `package.json`, add to `"scripts"`:

```json
"knowledge:validate": "node scripts/knowledge/validate.mjs",
"test:knowledge": "node --test scripts/knowledge/*.test.mjs"
```

- [ ] **Step 5: Run and confirm**

Run: `node --test scripts/knowledge/links.test.mjs`
Expected: PASS, 2 tests.

Run: `npm run knowledge:validate`
Expected: FAIL with `no concepts found under knowledge/` — correct, the tree does not exist yet. Task 4 fixes this.

- [ ] **Step 6: Commit**

```bash
git add scripts/knowledge/links.mjs scripts/knowledge/links.test.mjs \
        scripts/knowledge/tree.mjs scripts/knowledge/validate.mjs package.json
git commit -m "feat(knowledge): add tree walker, link check, and validate CLI"
```

---

### Task 4: Author the knowledge tree

**Files:**
- Create: 31 files under `knowledge/` per spec §4.

**Interfaces:**
- Consumes: `validate.mjs` (Task 3) as the acceptance check.
- Produces: the corpus every later task reads.

**Source material — do not invent content.** Every concept must be traceable to:
`AGENTS.md` (Learned User Preferences / Learned Workspace Facts), `apps/api/src/gototrack/gototrack-agent.controller.ts`, `packages/gototrack-mcp/README.md`, or a file in `docs/`. If you cannot cite a source for a claim, leave the section out and note it.

- [ ] **Step 1: Write `knowledge/index.md` — it declares the vocabulary**

```markdown
---
type: Index
title: GoGoCash knowledge base
description: OKF v0.1 knowledge tree for GoGoCash product and engineering agents.
tags: [audience:public, okf]
timestamp: 2026-07-26T00:00:00Z
---

# GoGoCash knowledge base

Open Knowledge Format v0.1. The file path is a concept's identity.

## Type vocabulary

OKF v0.1 defines no registered types, so these are local convention and are
declared here so the tree is self-describing.

| `type` | Meaning |
| --- | --- |
| `Index` | Navigation entry point for a directory |
| `Entity` | A thing with identity and fields (an Offer, a Merchant) |
| `Policy` | A rule that must be obeyed |
| `Flow` | An ordered sequence across systems |
| `Environment` | A deployment target and its addresses |
| `Surface` | A UI area and who owns it |
| `Runbook` | A procedure, usually linking into `docs/` |

## Audience

Every concept carries exactly one `audience:` tag. `audience:public` means a
third-party agent may read it. Everything else is `audience:internal`.
Default is internal.

## Domains

- [cashback](./cashback/index.md) — offers, rates, commission parsing
- [gototrack](./gototrack/index.md) — merchants, detection, activation
- [ledger](./ledger/index.md) — postback to wallet
- [delivery](./delivery/index.md) — environments and deploy lanes
- [surfaces](./surfaces/index.md) — UI ownership
- [identity](./identity/index.md) — auth and tokens
```

- [ ] **Step 2: Write `knowledge/log.md`**

```markdown
---
type: Index
title: Change log
description: Chronological history of concept additions, retirements, and material edits.
tags: [audience:internal, okf]
timestamp: 2026-07-26T00:00:00Z
---

# Change log

- **2026-07-26** — Tree created. 31 concepts migrated from `AGENTS.md` and source comments.
```

- [ ] **Step 3: Write the six domain `index.md` files**

Each follows the same shape: `type: Index`, one `audience:` tag, a one-paragraph scope statement, and a bulleted list of relative links to its concepts. Keep each under 30 lines — an agent reads these to decide whether to descend, so they must stay cheap.

- [ ] **Step 4: Write the 23 leaf concepts**

Use spec §4 for the file list and the one-line summary of each. Frontmatter template:

```yaml
---
type: Policy
title: Commission parsing
description: Offer.commissions are Involve-shaped objects, not strings.
resource: https://api.gogocash.co/agent/v1/gototrack/merchants/search
tags: [audience:internal, cashback, involve, money-path]
timestamp: 2026-07-26T00:00:00Z
---
```

Mark **public** only these, per spec §5's default-deny rule: `cashback/offer.md`, `cashback/commission-parsing.md`, `cashback/rate-display.md`, `gototrack/merchant.md`, `gototrack/detection-event.md`, `gototrack/activation.md`, `gototrack/activation-policy.md`, plus `knowledge/index.md`, `cashback/index.md`, and `gototrack/index.md`. **Everything else is `audience:internal`.**

- [ ] **Step 5: Scaffold `knowledge/gototrack/activation-policy.md` with the founder TODO**

```markdown
---
type: Policy
title: Activation policy
description: When an agent may activate cashback, and when it must refuse.
resource: https://api.gogocash.co/agent/v1/gototrack/activate-cashback
tags: [audience:public, gototrack, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Activation policy

## Id provenance (settled)

`detectionEventId`, `merchantId`, `offerId`, and `networkMerchantId` MUST all
originate from a single `match_merchant` response. An agent MUST NOT construct,
guess, or carry these across sessions. An agent MUST NOT compose a deeplink —
only surface the one `activate_cashback` returns.

## Decision rules

<!-- TODO(founder): fill before phase 3 exposes this publicly. Three questions:
     1. Multiple offers match one merchant — highest rate, or longest cookie window?
     2. When must an agent REFUSE to activate rather than proceed?
     3. Is re-activating an already-active session safe, or does it break attribution?
-->
```

> **Gate:** phase 3 must not ship while this `TODO` is present. Task 9 adds the check that enforces it.

- [ ] **Step 6: Validate**

Run: `npm run knowledge:validate`
Expected: `[knowledge] 31 concepts OK`. Fix every reported error before continuing — do not proceed on a red validator.

- [ ] **Step 7: Commit**

```bash
git add knowledge/
git commit -m "feat(knowledge): author OKF tree from AGENTS.md and source comments"
```

---

## Phase 2 — AGENTS.md generator + drift gate (R2)

### Task 5: Deterministic renderer

**Files:**
- Create: `scripts/knowledge/render.mjs`
- Test: `scripts/knowledge/render.test.mjs`

**Interfaces:**
- Consumes: the concept array from `readTree` (Task 3).
- Produces: `renderAgentsMd(concepts: Array<{file, data, body}>) => string`. Pure and deterministic — same input, byte-identical output.

- [ ] **Step 1: Write the failing test**

```js
// scripts/knowledge/render.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderAgentsMd } from './render.mjs';

const concepts = [
  { file: 'knowledge/cashback/index.md', data: { type: 'Index', title: 'Cashback' }, body: '' },
  {
    file: 'knowledge/cashback/rate-display.md',
    data: { type: 'Policy', title: 'Rate display', description: 'Compact 2.02%.' },
    body: '',
  },
];

describe('renderAgentsMd', () => {
  it('emits a generated-file banner', () => {
    assert.match(renderAgentsMd(concepts), /DO NOT EDIT/);
  });

  it('groups concepts under their domain heading', () => {
    const out = renderAgentsMd(concepts);
    assert.match(out, /## cashback/);
    assert.match(out, /Rate display.*Compact 2\.02%\./s);
  });

  it('is deterministic', () => {
    assert.equal(renderAgentsMd(concepts), renderAgentsMd(concepts));
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `node --test scripts/knowledge/render.test.mjs`
Expected: FAIL — module not found, then behaviour once stubbed.

- [ ] **Step 3: Implement**

```js
// scripts/knowledge/render.mjs
const BANNER = `<!-- DO NOT EDIT. Generated from knowledge/ by scripts/knowledge/generate-agents-md.mjs.
     Edit the concept file instead, then run: npm run knowledge:generate -->`;

export function renderAgentsMd(concepts) {
  const domains = new Map();
  for (const concept of concepts) {
    const parts = concept.file.split('/');
    if (parts.length < 3) continue; // knowledge/index.md and knowledge/log.md
    const domain = parts[1];
    if (!domains.has(domain)) domains.set(domain, []);
    domains.get(domain).push(concept);
  }

  const sections = [...domains.keys()].sort().map((domain) => {
    const rows = domains
      .get(domain)
      .filter((c) => c.data.type !== 'Index')
      .map((c) => `- **${c.data.title ?? c.file}** — ${c.data.description ?? ''} \`${c.file}\``)
      .join('\n');
    return `## ${domain}\n\n${rows}`;
  });

  return `${BANNER}\n\n# AGENTS.md\n\n${sections.join('\n\n')}\n`;
}
```

- [ ] **Step 4: Run and confirm pass**

Run: `node --test scripts/knowledge/render.test.mjs`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add scripts/knowledge/render.mjs scripts/knowledge/render.test.mjs
git commit -m "feat(knowledge): add deterministic AGENTS.md renderer"
```

---

### Task 6: Generator CLI, drift check, and pre-push wiring

**Files:**
- Create: `scripts/knowledge/generate-agents-md.mjs`
- Modify: root `package.json` (two scripts), `.githooks/pre-push`, `AGENTS.md` (becomes generated)

**Interfaces:**
- Consumes: `readTree` (Task 3), `renderAgentsMd` (Task 5).
- Produces: `npm run knowledge:generate` (writes) and `npm run knowledge:check` (exits 1 on drift).

> **⚠️ Read before this task.** `AGENTS.md` currently holds 21 KB of hand-written facts. Task 4 migrated them into `knowledge/`. **Diff the generated output against the current file and confirm nothing was lost before overwriting.** If a fact exists in `AGENTS.md` but not in the tree, go back to Task 4 and add the concept. The original is always recoverable via `git show HEAD:AGENTS.md`.

- [ ] **Step 1: Implement the CLI**

```js
// scripts/knowledge/generate-agents-md.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { readTree } from './tree.mjs';
import { renderAgentsMd } from './render.mjs';

const OUT = 'AGENTS.md';
const check = process.argv.includes('--check');
const rendered = renderAgentsMd(await readTree('knowledge'));

if (!check) {
  await writeFile(OUT, rendered, 'utf8');
  console.log(`[knowledge] wrote ${OUT}`);
  process.exit(0);
}

const current = await readFile(OUT, 'utf8').catch(() => '');
if (current !== rendered) {
  console.error(`[knowledge] ${OUT} is out of date with knowledge/.`);
  console.error('[knowledge] Run: npm run knowledge:generate');
  process.exit(1);
}
console.log(`[knowledge] ${OUT} is up to date`);
```

- [ ] **Step 2: Add npm scripts**

In root `package.json`:

```json
"knowledge:generate": "node scripts/knowledge/generate-agents-md.mjs",
"knowledge:check": "node scripts/knowledge/generate-agents-md.mjs --check"
```

- [ ] **Step 3: Verify the drift check actually fails before you trust it**

```bash
npm run knowledge:generate
npm run knowledge:check          # expect: up to date
printf '\ndrift\n' >> AGENTS.md
npm run knowledge:check          # expect: exit 1, "out of date"
npm run knowledge:generate       # restore
```

Expected: the middle command exits non-zero. If it does not, the gate is decorative — stop and fix it.

- [ ] **Step 4: Wire the pre-push filter**

In `.githooks/pre-push`, after the existing `API=0; APP=0; ADMIN=0` block, add `KNOWLEDGE=0` and its filters, mirroring the existing `touched` style exactly:

```sh
KNOWLEDGE=0
touched '^knowledge/' && KNOWLEDGE=1
touched '^scripts/knowledge/' && KNOWLEDGE=1
touched '^AGENTS\.md$' && KNOWLEDGE=1
```

Then, immediately before the repo-wide `knip` line, add:

```sh
if [ "$KNOWLEDGE" = 1 ]; then
  run 'know · tests'     npm run test:knowledge
  run 'know · validate'  npm run knowledge:validate
  run 'know · drift'     npm run knowledge:check
fi
```

Also add `KNOWLEDGE=1` to the root-config fan-out branch alongside `API=1; APP=1; ADMIN=1`.

- [ ] **Step 5: Prove the hook fires**

```bash
git add -A && git commit -m "chore: wire knowledge gate"
git push --dry-run 2>&1 | grep -E 'know ·|all gates passed'
```

Expected: the three `know ·` lines appear. If they do not, the path filter is wrong — check that `touched` is matching against paths relative to repo root.

- [ ] **Step 6: Commit**

```bash
git add scripts/knowledge/generate-agents-md.mjs package.json .githooks/pre-push AGENTS.md
git commit -m "feat(knowledge): generate AGENTS.md and gate drift in pre-push"
```

---

## Phase 3 — MCP Resources (R1)

> **R1 announcement required.** This phase changes what third parties can read. Ships env-flagged **off**. Do not enable in any deployed environment without telling the founder and confirming `activation-policy.md` has no `TODO` left.

### Task 7: Single-source agent routes + resource cross-check

**Files:**
- Create: `packages/gototrack-mcp/src/agentRoutes.ts`
- Test: `packages/gototrack-mcp/src/agentRoutes.test.ts`
- Modify: `scripts/knowledge/rules.mjs` (add `checkResource`), `scripts/knowledge/validate.mjs`

**Interfaces:**
- Produces: `AGENT_ROUTES: readonly string[]` — the four `/agent/v1/gototrack/*` paths, and `isAgentRoute(url: string) => boolean`.
- Consumed by: `validate.mjs`, which rejects a `resource:` that points at `/agent/v1/` but matches no known route.

- [ ] **Step 1: Write the failing test**

```ts
// packages/gototrack-mcp/src/agentRoutes.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AGENT_ROUTES, isAgentRoute } from './agentRoutes.js';

describe('agentRoutes', () => {
  it('lists the four agent routes', () => {
    assert.equal(AGENT_ROUTES.length, 4);
  });

  it('accepts a known route', () => {
    assert.ok(isAgentRoute('https://api.gogocash.co/agent/v1/gototrack/timeline'));
  });

  it('rejects an invented route', () => {
    assert.equal(isAgentRoute('https://api.gogocash.co/agent/v1/gototrack/refund'), false);
  });

  it('ignores non-agent URLs', () => {
    assert.equal(isAgentRoute('https://gogocash.co/learn'), false);
  });
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `npm run test -w @gogocash/gototrack-mcp`
Expected: FAIL — `agentRoutes.js` not found.

- [ ] **Step 3: Implement**

```ts
// packages/gototrack-mcp/src/agentRoutes.ts
// Single source of truth for the /agent/v1 surface. The knowledge validator
// cross-checks every OKF `resource:` against this list, so a renamed route
// fails the gate instead of silently orphaning a concept.
export const AGENT_ROUTES = [
  '/agent/v1/gototrack/merchants/search',
  '/agent/v1/gototrack/match-merchant',
  '/agent/v1/gototrack/activate-cashback',
  '/agent/v1/gototrack/timeline',
] as const;

const PREFIX = '/agent/v1/';

export function isAgentRoute(url: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  if (!pathname.startsWith(PREFIX)) return false;
  return (AGENT_ROUTES as readonly string[]).includes(pathname);
}
```

- [ ] **Step 4: Add the validator rule**

Append to `scripts/knowledge/rules.mjs`:

```js
// Mirrors packages/gototrack-mcp/src/agentRoutes.ts. Task 7's test asserts the
// two lists stay identical, so a drift here fails the MCP suite.
export const AGENT_ROUTES = [
  '/agent/v1/gototrack/merchants/search',
  '/agent/v1/gototrack/match-merchant',
  '/agent/v1/gototrack/activate-cashback',
  '/agent/v1/gototrack/timeline',
];

export function checkResource(file, data) {
  if (!data.resource) return [];
  let pathname;
  try {
    pathname = new URL(data.resource).pathname;
  } catch {
    return [`${file}: resource is not a valid URL — "${data.resource}"`];
  }
  if (!pathname.startsWith('/agent/v1/')) return [];
  return AGENT_ROUTES.includes(pathname)
    ? []
    : [`${file}: resource points at unknown agent route "${pathname}"`];
}
```

Then call it in `validate.mjs` alongside `checkConcept`:

```js
errors.push(...checkConcept(file, data));
errors.push(...checkResource(file, data));
```

…and add `checkResource` to that file's import from `./rules.mjs`.

- [ ] **Step 5: Add the anti-drift test between the two lists**

Append to `packages/gototrack-mcp/src/agentRoutes.test.ts`:

```ts
it('stays in sync with the knowledge validator route list', async () => {
  const rules = await import('../../../scripts/knowledge/rules.mjs');
  assert.deepEqual([...AGENT_ROUTES], rules.AGENT_ROUTES);
});
```

- [ ] **Step 6: Run both suites**

Run: `npm run test -w @gogocash/gototrack-mcp` → Expected: PASS, 5 new tests.
Run: `npm run knowledge:validate` → Expected: `31 concepts OK`.

- [ ] **Step 7: Commit**

```bash
git add packages/gototrack-mcp/src/agentRoutes.ts \
        packages/gototrack-mcp/src/agentRoutes.test.ts \
        scripts/knowledge/rules.mjs scripts/knowledge/validate.mjs
git commit -m "feat(mcp): single-source agent routes and cross-check OKF resources"
```

---

### Task 8: MCP Resources with audience filtering — the leak test

**Files:**
- Create: `packages/gototrack-mcp/src/resources.ts`
- Test: `packages/gototrack-mcp/src/resources.test.ts`
- Modify: `packages/gototrack-mcp/src/server.ts`, `packages/gototrack-mcp/src/server.test.ts`

**Interfaces:**
- Consumes: `createGototrackMcpServer` (existing, `server.ts`).
- Produces: `loadPublicConcepts(root: string) => Promise<Array<{ uri: string, file: string, title: string, description: string, source: string }>>`. `createGototrackMcpServer` gains an optional `concepts` option; when present and non-empty it registers one MCP resource per concept.

**This is the critical-path security task.** The leak test is not optional.

- [ ] **Step 1: Write the failing tests — leak test first**

```ts
// packages/gototrack-mcp/src/resources.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterPublic } from './resources.js';

const concepts = [
  { file: 'knowledge/cashback/offer.md', data: { tags: ['audience:public'] }, body: 'public' },
  { file: 'knowledge/delivery/legacy-gcp.md', data: { tags: ['audience:internal'] }, body: 'secret' },
  { file: 'knowledge/surfaces/theme-scope.md', data: { tags: [] }, body: 'untagged' },
];

describe('filterPublic', () => {
  it('keeps only audience:public concepts', () => {
    assert.deepEqual(filterPublic(concepts).map((c) => c.file), ['knowledge/cashback/offer.md']);
  });

  it('drops untagged concepts — default deny', () => {
    assert.equal(filterPublic(concepts).some((c) => c.file.includes('theme-scope')), false);
  });
});
```

```ts
// append to packages/gototrack-mcp/src/server.test.ts
it('never lists an audience:internal concept', async () => {
  const gototrackClient = createClientStub();
  const server = createGototrackMcpServer({
    client: gototrackClient,
    authToken: 'customer-jwt',
    concepts: [
      { uri: 'okf:///cashback/offer.md', file: 'knowledge/cashback/offer.md',
        title: 'Offer', description: 'public', source: '# public' },
    ],
  });
  const client = new Client({ name: 'leak-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    const { resources } = await client.listResources();
    assert.equal(resources.length, 1);
    assert.equal(resources[0].uri, 'okf:///cashback/offer.md');
    for (const resource of resources) {
      assert.doesNotMatch(JSON.stringify(resource), /internal/i);
    }
  } finally {
    await client.close();
    await server.close();
  }
});

it('registers no resources when none are supplied', async () => {
  const pair = await createTestPair();
  try {
    const { resources } = await pair.client.listResources();
    assert.deepEqual(resources, []);
  } finally {
    await pair.close();
  }
});
```

- [ ] **Step 2: Run and watch them fail**

Run: `npm run test -w @gogocash/gototrack-mcp`
Expected: FAIL — `filterPublic` not found; `listResources` returns a method-not-found error because no resources are registered.

- [ ] **Step 3: Implement `resources.ts`**

```ts
// packages/gototrack-mcp/src/resources.ts
// Audience gate for OKF concepts exposed over MCP. Default-deny: a concept
// without an explicit audience:public tag is never listed.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export type ConceptInput = {
  file: string;
  data: { tags?: string[]; title?: string; description?: string };
  body: string;
};

export type PublicConcept = {
  uri: string;
  file: string;
  title: string;
  description: string;
  source: string;
};

export function filterPublic(concepts: ConceptInput[]): ConceptInput[] {
  return concepts.filter((c) => (c.data.tags ?? []).includes('audience:public'));
}

export async function loadPublicConcepts(root: string): Promise<PublicConcept[]> {
  const files: string[] = [];
  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.md')) files.push(full);
    }
  }
  await walk(root);

  const concepts: ConceptInput[] = [];
  for (const full of files.sort()) {
    const source = await readFile(full, 'utf8');
    const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source);
    if (!match) continue;
    const data: ConceptInput['data'] = {};
    for (const line of match[1].split('\n')) {
      const sep = line.indexOf(':');
      if (sep === -1) continue;
      const key = line.slice(0, sep).trim();
      const raw = line.slice(sep + 1).trim();
      if (key === 'tags') {
        data.tags = raw.slice(1, -1).split(',').map((v) => v.trim()).filter(Boolean);
      } else if (key === 'title' || key === 'description') {
        data[key] = raw;
      }
    }
    concepts.push({ file: path.relative(process.cwd(), full), data, body: match[2] });
  }

  return filterPublic(concepts).map((c) => ({
    uri: `okf:///${path.relative(root, c.file).split(path.sep).join('/')}`,
    file: c.file,
    title: c.data.title ?? c.file,
    description: c.data.description ?? '',
    source: c.body,
  }));
}
```

- [ ] **Step 4: Register the resources in `server.ts`**

Extend `CreateGototrackMcpServerOptions`:

```ts
import type { PublicConcept } from './resources.js';

type CreateGototrackMcpServerOptions = {
  client: GototrackToolClient;
  authToken?: string;
  concepts?: PublicConcept[];
};
```

Then, immediately before `return server;`:

```ts
  for (const concept of concepts ?? []) {
    server.registerResource(
      concept.file,
      concept.uri,
      {
        title: concept.title,
        description: concept.description,
        mimeType: 'text/markdown',
      },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: 'text/markdown', text: concept.source }],
      }),
    );
  }
```

Add `concepts` to the destructured parameter list at the top of the function.

- [ ] **Step 5: Run and confirm pass**

Run: `npm run test -w @gogocash/gototrack-mcp`
Expected: PASS. The leak test and the no-resources test both green.

- [ ] **Step 6: Commit**

```bash
git add packages/gototrack-mcp/src/resources.ts \
        packages/gototrack-mcp/src/resources.test.ts \
        packages/gototrack-mcp/src/server.ts \
        packages/gototrack-mcp/src/server.test.ts
git commit -m "feat(mcp): expose audience:public OKF concepts as MCP resources"
```

---

### Task 9: Env flag, TODO gate, and pre-push MCP coverage

**Files:**
- Modify: `packages/gototrack-mcp/src/index.ts`, `packages/gototrack-mcp/src/client.ts` (config only), `packages/gototrack-mcp/README.md`, `.githooks/pre-push`, `scripts/knowledge/validate.mjs`

**Interfaces:**
- Consumes: `loadPublicConcepts` (Task 8), `resolveGototrackMcpConfig` (existing).
- Produces: resources load only when `GOGOCASH_OKF_RESOURCES=1`.

- [ ] **Step 1: Add the flag in `index.ts`**

```ts
import { loadPublicConcepts } from './resources.js';

const concepts =
  process.env.GOGOCASH_OKF_RESOURCES === '1'
    ? await loadPublicConcepts(process.env.GOGOCASH_OKF_ROOT ?? 'knowledge')
    : [];

const server = createGototrackMcpServer({
  client,
  authToken: config.authToken,
  concepts,
});
```

- [ ] **Step 2: Add the TODO gate to `validate.mjs`**

Before the final error report:

```js
// Phase 3 must not ship a public concept that still has an unanswered TODO.
for (const { file, data, body } of concepts) {
  const isPublic = (data.tags ?? []).includes('audience:public');
  if (isPublic && body.includes('TODO(founder)')) {
    errors.push(`${file}: public concept still contains an unanswered TODO(founder)`);
  }
}
```

- [ ] **Step 3: Verify the gate blocks correctly**

Run: `npm run knowledge:validate`
Expected: **FAIL** — `activation-policy.md: public concept still contains an unanswered TODO(founder)`.

> This failure is correct and intended. It is the mechanism that stops phase 3 shipping before the founder answers the three activation questions. **Do not delete the TODO to make it pass.** Either the founder fills it in, or flip that concept to `audience:internal` until they do.

- [ ] **Step 4: Add the MCP path filter to `.githooks/pre-push`**

Alongside the other filters:

```sh
MCP=0
touched '^packages/gototrack-mcp/' && MCP=1
```

And before the `knip` line:

```sh
if [ "$MCP" = 1 ]; then
  run 'mcp  · tests'  npm run test -w @gogocash/gototrack-mcp
fi
```

> **Why:** the hook currently maps `^packages/` to the api/app/admin suites but never runs the MCP package's own tests. Without this, the leak test from Task 8 never runs automatically.

- [ ] **Step 5: Document the flag in the MCP README**

Add to the Environment table:

| `GOGOCASH_OKF_RESOURCES` | No | unset — resources disabled. Set to `1` to expose `audience:public` OKF concepts. |
| `GOGOCASH_OKF_ROOT` | No | `knowledge` |

- [ ] **Step 6: Full verification**

```bash
npm run test -w @gogocash/gototrack-mcp
npm run test:knowledge
npm run knowledge:check
npx knip --no-progress
```

Expected: all green except `knowledge:validate`, which stays red until the founder resolves the TODO. State that explicitly in the handoff — do not report the task as fully done while a gate is red.

- [ ] **Step 7: Commit**

```bash
git add packages/gototrack-mcp/src/index.ts packages/gototrack-mcp/README.md \
        scripts/knowledge/validate.mjs .githooks/pre-push
git commit -m "feat(mcp): env-flag OKF resources and gate unanswered public TODOs"
```

---

## Self-Review

**Spec coverage:**

| Spec section | Task |
|---|---|
| §4 tree (31 files) | Task 4 |
| §5 frontmatter contract | Tasks 1, 2 |
| §5 default-deny audience | Tasks 2, 8 |
| §6 MCP resources/list + read | Task 8 |
| §6 env flag, default off | Task 9 |
| §7 execution flow (id provenance rule) | Task 4 Step 5 |
| §8 validator | Tasks 1–3, 7 |
| §8 generator + drift gate | Tasks 5, 6 |
| §8 leak test | Task 8 |
| §8 route cross-check | Task 7 |
| §8 MCP tests in pre-push | Task 9 |
| §9 phasing + rollback | Phase headers |
| §10 activation-policy TODO | Task 4 Step 5, gated by Task 9 |

No gaps found.

**Placeholder scan:** the only `TODO` is `TODO(founder)` in Task 4 Step 5 — a deliberate, gated, spec-documented open item with the three questions written out, enforced by a validator rule in Task 9. Not a plan placeholder.

**Type consistency:** `parseFrontmatter` → `{data, body}` used identically in Tasks 3, 5, 6. `checkConcept(file, data)` and `checkResource(file, data)` share one signature. `AGENT_ROUTES` is defined twice (TS + mjs) by necessity — Task 7 Step 5 adds the test that keeps them identical. `PublicConcept` produced by Task 8 is consumed unchanged by Task 9.
