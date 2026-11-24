# Pass null or a sentinel instead of undefined to test an omitted defaulted parameter

- Lesson: Never construct a service "without" an optional dependency by passing `undefined` to a helper that has a default parameter value; pass `null` or a sentinel and confirm the recording exercises the absent branch.
- Why: In #6907 step 12, `buildExplore(undefined)` fell back to the default `FeeRate` model, recording a `feerates` find and outputting 25 instead of the absent-model path.
- Source: #6907 (6907-0546433.md), 23 Nov 2026
