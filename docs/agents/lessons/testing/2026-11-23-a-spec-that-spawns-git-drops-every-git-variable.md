# A spec that spawns git must drop every GIT_* variable

- Lesson: A spec that spawns git in a temp folder must drop every GIT_* variable from the child environment (`gitSafeEnv` in policy-category-integrity-qa.spec.ts). Measured on 23 Nov 2026 (#6979 M2): hooks export GIT_DIR and GIT_INDEX_FILE, and under them the new merge test flipped core.bare to true and committed into the outer repo.
- Why: `cwd` does not override an inherited GIT_DIR. One .git serves the main checkout and every worktree, so a hook environment would flip core.bare and commit on the shared repository. The helper is `gitSafeEnv` in `apps/api/src/test-support/git-safe-env.ts`. The policy spec and the transaction inventory spec both import it.
- Source: #6979
