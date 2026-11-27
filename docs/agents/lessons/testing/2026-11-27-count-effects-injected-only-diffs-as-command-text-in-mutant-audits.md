# Count effects.injected-only differences as command text in answers-only mutant audits

- Lesson: In an answers-only mutant audit, classify a step whose only differing recorded field is `effects.injected` as command text alongside `commands` and `wire`.
- Why: `effects.injected` records the hooked call's filter and update arguments, so on #7091 four filter-only mutants appeared killed by an answer at steps 112, 113, 215, and 421 until reclassified.
- Source: #7091 (`notes/reviews/7091-87ed9ee.md`, `notes/lessons-inbox.md`)
