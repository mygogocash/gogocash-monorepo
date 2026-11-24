# Wrap commandStarted probe listeners in try/catch and call toBSON() before serializing

- Lesson: Wrap every `commandStarted` probe listener in `try/catch` (since throwing inside the listener fails the MongoDB command itself), convert Mongoose values with `toBSON()` first, and serialize with a type-keeping JSON replacer (`this[key]` for `ObjectId` and `Date`) rather than `EJSON.stringify` or recursive `exact()` on `DocumentArray`.
- Why: An `EJSON` probe in #6936 threw and dropped 5 recorded steps, and `exact()` in #6945 hit `Maximum call stack size exceeded` on a Mongoose `DocumentArray`.
- Source: #6936, #6945 (6936-6c9de84.md, 6945-88a7039.md), 23 Nov 2026
