# Diff tier, lock and winning rule across every tracked file on risk-tier edits

- Lesson: To prove a risk-tier rule has no unintended side effect, compare the tier, lock and winning rule for every tracked file (`git ls-tree -r`) under `main`'s config and the PR's, and check all readers (`apps/api` audits and `scripts/sample-merged.mjs`, not only automerge and the CI reviewer).
- Why: A literal glob must change exactly one path, and config edits or rule moves can silently affect downstream audits and sampling scripts.
- Source: #6990 (`notes/reviews/6990-fa6d12a.md`)
