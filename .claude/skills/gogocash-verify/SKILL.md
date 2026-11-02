---
name: gogocash-verify
description: >
  Prove a GoGoCash change on the local stack and attach proof artifacts to the
  PR. Mirror of .cursor/skills/verify-gogocash for Claude Code / ECC agents.
  Use before marking a PR ready or when proof-required /
  awaiting-founder-proof applies. Never touches prod, env, or DB schema.
---

# gogocash-verify (mirror)

Canonical skill body, feature map, and scripts live at:

**`.cursor/skills/verify-gogocash/`**

Read that `SKILL.md` and run:

```bash
node .cursor/skills/verify-gogocash/scripts/doctor.mjs
node .cursor/skills/verify-gogocash/scripts/drive-admin-signin.mjs
node .cursor/skills/verify-gogocash/scripts/cleanup.mjs
```

Evidence: gitignored `.verify-evidence/<branch>/` — attach to the PR; never
commit. Feature stubs: `.cursor/skills/verify-gogocash/features/`.

Upkeep: pstack `/maintain-verification-skill` against
`.cursor/skills/verify-gogocash/`.
