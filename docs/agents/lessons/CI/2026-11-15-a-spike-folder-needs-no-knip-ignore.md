# A spike folder needs no knip ignore, because knip's root project is scripts/ only

- Lesson: Before adding a folder to `ignore` in `knip.json`, run `npm exec -- knip --no-progress` with and without the entry; for a new top-level folder such as `spikes/`, it passes without one.
- Why: the root workspace's `project` is `scripts/**/*.{js,mjs,cjs}`, so knip never reads `spikes/`; the entry only adds a "Remove from ignore" hint, and editing `knip.json` makes the push gate and CI treat the PR as a root change (typecheck and lint in every workspace).
- Source: #6343
