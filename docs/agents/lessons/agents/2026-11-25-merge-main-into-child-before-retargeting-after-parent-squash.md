# Merge main into a stacked child PR before retargeting after parent squash-merge

- Lesson: When the parent of a stacked PR is squash-merged, merge `main` into the child PR before retargeting its base to `main`.
- Why: Otherwise the child hits `add/add` conflicts on every file both touched and its 3-dot diff still counts the parent's files against the 100-file founder-lock cap (`#6897` failed on 103 paths after `#6893` squash-merged).
- Source: #6897, #6893 (`notes/reviews/6897-edb9119.md`)
