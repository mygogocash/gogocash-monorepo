# APFS-clone lockfile-matched node_modules into review worktrees instead of running npm ci

- Lesson: In a review worktree without `node_modules`, APFS-clone (`/bin/cp -c -R`) the root, `apps/api`, and `packages/*` `node_modules` from a recent worktree whose `node_modules/.package-lock.json` matches the head's lockfile (0 version differences). Avoid `npm ci`, whose root `prepare` writes `core.hooksPath` to the shared repo config, and verify the donor first because the primary checkout can be stale.
- Why: In #6874 round 1 re-check, 8 folders cloned in 28 seconds cleanly, whereas the primary checkout's install lacked 207 non-optional packages.
- Source: #6874 (6874-cd60ff4.md), 23 Nov 2026
