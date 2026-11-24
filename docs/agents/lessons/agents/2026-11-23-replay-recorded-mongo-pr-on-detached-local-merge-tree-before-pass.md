# Replay recorded Mongo specs on a detached local merge-tree before PASS

- Lesson: When `main` moved after a recorded-suite PR's base and per-PR CI skips `*.mongo.spec.ts`, simulate the merge without creating a ref: run `git merge-tree --write-tree origin/main <head>`, `git commit-tree <tree> -p <main> -p <head>`, detach to that commit, replay the recorded specs, and detach back.
- Why: On #6873 and #6880, `main` moved (including shared recording kits such as `offer-routes-recording.ts`) after the PR base, and per-PR CI could not catch a stale recorded spec.
- Source: #6873, #6880 (6873-ec343af.md, 6880-90257c2-opus.md), 23 Nov 2026
