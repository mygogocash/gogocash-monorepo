# Run an inventory generator on main before calling a PR inventory stale

- Lesson: Before marking a PR's inventory stale in review, run the same inventory generator on `origin/main` to confirm whether `main` itself produces the diff.
- Why: On #6952 (`c4c144177a`), `audit:script-inventory` rewrote `script-inventory.json` and `.md` identically on both the PR head and `main` (`02a30ff046`) because a lesson already on `main` named a script.
- Source: #6952 (`notes/reviews/6952-c4c1441.md`)
