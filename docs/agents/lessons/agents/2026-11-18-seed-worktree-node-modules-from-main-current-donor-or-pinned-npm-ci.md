# Seed a fresh worktree's node_modules from the main-current donor cache or pinned npm 12.0.1

- Lesson: To populate `node_modules` in a fresh review worktree, compare `package-lock.json` SHAs (`shasum` only, never `du -sk` across sibling worktrees) and `cp -c -R` from `~/.cache/gogocash-nm-donor/main-current/` (root, `apps/api`, and `packages/*/node_modules`, verifying `@gogocash/*` links resolve inside the tree) rather than the main checkout, or run `npm ci` with the pinned npm 12.0.1 and check the entry count.
- Why: A `du -sk` scan across sibling `node_modules` timed out after 120 s on `#6776`, the main checkout's `node_modules` trailed `main` on `#6787` (missing `@prisma/adapter-pg`), and `#6773` needed a verified 1,339-entry install.
- Source: #6773 ([6773-15fc560-firstpass]), #6776 ([6776-56f94d6-firstpass]), #6787 ([6787-2236cc2-firstpass])
