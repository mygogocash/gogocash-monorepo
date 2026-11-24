# Run an unmutated baseline and a wire-only control on answers-only mutant passes

- Lesson: When stripping `effects.commands`, `effects.wire`, and `failures` for an answers-only mutant pass (via `RECORDED_ANSWERS_ONLY_ROOT` or a harness patch), run an unmutated baseline first and include a wire-only control mutant that dies in normal mode and survives answers-only.
- Why: Without an unmutated baseline and a wire-only control (`actorLabelsFor` ids uncleaned in #6875), answers-only kills prove nothing; on #6875 this caught a history `_id` sort swap that died only in normal mode.
- Source: #6874, #6875 (6874-d0a2ca1.md, 6875-9e1416c.md), 23 Nov 2026
