# Run the main side of a probe via git checkout --detach origin/main in your worktree

- Lesson: To run the `main` side of an old-against-new probe without a second tree or `node_modules` clone, run `check-hidden-code` on `origin/main` first, `git checkout --detach origin/main` in your worktree, apply the same scratch patch, restore by sha256, and return to head with `git status` clean.
- Why: In the #6879 review, detaching to `origin/main` ran the `main` side of the probe in one run without cloning a second `node_modules` tree.
- Source: #6879 (6879-fa26aad.md), 23 Nov 2026
