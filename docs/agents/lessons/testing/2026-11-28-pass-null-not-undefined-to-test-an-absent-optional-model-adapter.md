# Pass null, not undefined, to build an absent-model adapter in contract tests

- Lesson: Build an "absent model" adapter directly or pass `null`, never `undefined`, when testing optional-model fallback behavior.
- Why: In `#6908`, passing `undefined` to a helper with a default parameter substituted the real `FeeRate` model back in, so both absent-`FeeRate` tests ran with `FeeRate` present and `M02` passed on MongoDB.
- Source: #6908 (`notes/reviews/6908-430caf2.md`)
