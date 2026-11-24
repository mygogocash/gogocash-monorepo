# Run the founder-lock check from your own worktree using a plain copy of main risk-tier

- Lesson: Do not run `bin/founder-lock-chunked` in a review because it `cd`s into and fetches inside the main checkout. Copy `main`'s `risk-tier.mjs` and its config into a plain (non-symlinked) folder such as `~/.cache/gogocash-gate/rt-<main12>`, pipe `git diff -z --name-only --no-renames <base> <head>` through `xargs -0 -n 100`, and include one known-locked path as a positive control.
- Why: The `bin/founder-lock-chunked` wrapper mutates the main checkout, which review rules forbid, whereas running `main`'s cached copy in chunks of 100 worked cleanly on #6861 and #6867.
- Source: #6861, #6867 (6861-d6f0964.md, 6867-ced5ded.md), 23 Nov 2026
