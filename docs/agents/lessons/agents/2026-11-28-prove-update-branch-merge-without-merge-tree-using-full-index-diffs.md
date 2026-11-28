# Prove a GitHub update-branch merge exact without merge-tree using two full-index diffs

- Lesson: Under a write-nothing brief, prove a GitHub `update-branch` merge exact without running `git merge-tree` by checking two `--full-index --no-renames` byte comparisons: its first-parent diff equals `main`'s own diff, and its second-parent diff equals the PR's diff against the previous `main`.
- Why: On `#7093`, `720d4d3881..70b1f97863` matched `#7106`'s 88 lesson files and `87dae6c88d..70b1f97863` matched `50fd740649..720d4d3881` without writing any tree objects.
- Source: #7093 (`notes/reviews/7093-70b1f97.md`)
