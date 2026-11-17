# Keep both sides in append-only lint-model-injection conflicts

- Lesson: When two Parts both add to `MODULES_BEHIND_THE_LAYER` or `EXCEPTIONS` in `scripts/lint-model-injection.mjs`, resolve the append-only conflict by keeping both sides (`main` entries first), then run `node --check`, the lint, and its test; stop on any other conflict shape.
- Why: On 16 Nov 2026, `#6651` and `#6652` each conflicted with `main` in `scripts/lint-model-injection.mjs`, and the merge script stopped on both until taught this append-only rule.
- Source: #6651, #6652, coordinator notes, 17 Nov 2026
