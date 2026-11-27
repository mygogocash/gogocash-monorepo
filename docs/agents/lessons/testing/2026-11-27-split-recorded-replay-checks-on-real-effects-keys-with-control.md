# Split recorded replay checks on real effects keys and run a split-only control first

- Lesson: When splitting a recorded replay `toStrictEqual` check to classify failures, use the recording's real nested keys (`call`, `output`, `effects.rows`, `effects.warnings`, `effects.commands`) and run the split alone as a passing control before testing mutants.
- Why: Splitting on non-existent top-level keys (`live.rows`, `live.commands`) passed every individual assertion trivially on #6921 (`undefined === undefined`) until rewritten to `effects.*`.
- Source: #6921 (`notes/reviews/6921-2c5f9b1.md`)
