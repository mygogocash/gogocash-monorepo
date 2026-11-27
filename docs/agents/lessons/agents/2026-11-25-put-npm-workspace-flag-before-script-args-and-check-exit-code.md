# Put npm -w workspace before -- script args and check every exit code

- Lesson: Put the workspace flag before the script command (`npm run -s -w ws $cmd`) and check the exit code of every regeneration command.
- Why: Writing `npm run -s $cmd -w ws` when `cmd='script -- --flag'` places `-w ws` after `--`, so npm looks for the script in the root package, exits 1, and leaves the tree clean — looking like a byte-identical regeneration.
- Source: #6982 (`notes/reviews/6982-c3ec5f3.md`)
