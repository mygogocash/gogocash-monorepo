# Run prettier --write through rtk proxy, and trust only lint:ci's check

- Lesson: Format with `rtk proxy npx prettier --write <files>` from `apps/api`, and before a commit read `rtk proxy npx prettier --check <files>` (or `npm run lint:ci`), not the summary a plain `npx prettier --write ... | tail` prints in a Claude Code session.
- Why: On #6929's fix round 1 a plain `npx prettier --write` of a new spec, piped to `tail`, printed "Prettier: All files formatted correctly" (a line the real prettier never prints) and left a three-line signature that `lint:ci` then refused. The commit went in unformatted and needed a format-only follow-up, proven by identical emitted JS.
- Source: #6929 (fix round 1)
