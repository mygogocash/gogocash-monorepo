# Scope a new HTTP recording effect to the steps that own it

- Lesson: In `useRecordedApp`, gate the new `EffectSource.begin()` and return `undefined` from its `end()` on older steps. Replay the full existing recording set before committing the added effect.
- Why: `recordedResponses` round-trips effects through JSON. An `undefined` effect is omitted, so earlier fixtures still compare byte for byte. An empty array is serialized and changes those fixtures.
- Source: #6464 Part 3 PR A, `apps/api/src/brand/brand.recorded.mongo.spec.ts`.
