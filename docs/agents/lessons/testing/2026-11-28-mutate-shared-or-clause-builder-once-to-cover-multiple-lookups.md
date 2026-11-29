# Mutate inside a shared $or clause builder once to cover multiple lookups

- Lesson: When verifying that every field of a shared `$or` clause is pinned across multiple callers, drop each field once inside the shared clause builder rather than repeating each mutant at every call site.
- Why: On `#6906`, mutating `DG`, `DF`, `DB`, and `DP` in the shared builder verified all eight per-field steps across both lookups in eight replays instead of sixteen.
- Source: #6906 (`notes/reviews/6906-af8e655-mythos.md`)
