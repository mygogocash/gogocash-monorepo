---
type: Directive
title: PR body issue links
description: PR bodies use only Refs #N — never Closes/Fixes/Resolves (including negated forms) or do-not-merge prose; hold merges with draft state or a do-not-merge label.
tags: [audience:internal, practice]
timestamp: 2026-10-08T00:00:00Z
---

# PR body issue links

GitHub treats closing keywords in PR bodies as close commands, including
negated phrases such as "Does not close #N". Do-not-merge prose does not stop
a merge on this repo's Free plan (no branch protection).

**Rules**

- Link issues with `Refs #N` only.
- Never write `Closes` / `Fixes` / `Resolves` (or closed/fixed/resolved /
  closing/fixing/resolving), including "does not close #N".
- Hold a merge with GitHub **draft** state or the `do-not-merge` label — not
  prose like "do not merge" / "stay draft".

CI: `.depot/workflows/pr-body.yml` runs `scripts/check-pr-body.mjs` on PR
opened, edited, synchronize, and reopened. Automerge only merges when every
check is green, so a red check stops automation.
