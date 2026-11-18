# Give every bounded retry its own "fails twice" step

- Lesson: Give every bounded retry its own "fails twice" step: the feed read stops after one retry (involve.service.ts:3334, `!isRetry`) but only conversion/:offer_id has a step that answers 401 twice (77).
- Why: Mutant g03 (unbounded feed retry) survives all 86 steps of #6771.
- Source: #6771 ([6771-bff972d])
