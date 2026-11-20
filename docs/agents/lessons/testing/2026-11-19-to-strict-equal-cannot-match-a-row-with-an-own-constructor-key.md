# `toStrictEqual` cannot match a row that holds an own `constructor` key

- Lesson: Leave a key named `constructor` out of any recorded or expected row compared with `toStrictEqual` (the recorded-service-call harness uses it). Jest's type check compares `a.constructor === b.constructor`; an own `constructor` key holding an object is a different object on each side, so the comparison fails with "serializes to the same string" even when the data is identical. A key named `__proto__` is fine. Use `toEqual`, or compare JSON text, if a `constructor` key must be covered.
- Why: #6399 Part 4's recorded step `07-awkward-rows` first stored `{"__proto__":{...},"constructor":{...}}` in a row. It recorded, then failed every replay on unchanged code in all three time zones. Dropping the `constructor` key, and re-recording on the unchanged code, fixed it.
- Source: #6399 Part 4 (`apps/api/src/pdpa/pdpa-gather.recorded.mongo.spec.ts`)
