# Do not symlink root node_modules

- Lesson: Do not symlink the root `node_modules`, because `@gogocash/*` workspace links are relative and through a symlink they resolve into another worktree, so a spec silently runs that branch's contracts.
- Why: When lockfile hashes match, clone with copy-on-write instead. After a clone, an absolute link can point at a third worktree, and on macOS `ln -sfn` with `-n` replaced the link itself, so remove the old link before creating a new one.
- Source: #4919
