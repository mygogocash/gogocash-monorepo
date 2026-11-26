# Classify large merges by comparing blob ids across base, parents and merge

- Lesson: Use a 4-way git blob-id classifier across merge-base, both parents and the merge tree to reduce a large merge-of-main diff to the paths differing from both sides, then explain those via regeneration.
- Why: On `#6982`, a blob-id classifier reduced a 600-path merge-of-main down to 11 changed paths (plus 3 deletions from `main`), each confirmed byte-identical after regeneration.
- Source: #6982 (`notes/reviews/6982-0951659.md`)
