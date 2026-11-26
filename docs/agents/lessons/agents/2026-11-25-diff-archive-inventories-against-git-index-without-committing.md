# Diff regenerated archive inventories against git add -A without committing

- Lesson: To regenerate inventories on a merge tree, extract `git archive <tree>` into a scratch folder, run `git init && git add -A`, run the generators, and read `git diff --stat` against the index without committing.
- Why: The agent hook guard refuses `--no-verify` and `core.hooksPath` overrides on scratch commits, while diffing against the index avoids committing and leaves tracked-but-ignored files outside `docs/migration` out of the index.
- Source: #6978 (`notes/reviews/6978-5426e17.md`)
