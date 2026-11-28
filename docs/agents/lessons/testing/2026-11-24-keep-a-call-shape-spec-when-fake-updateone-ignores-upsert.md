# Keep a call-shape spec beside contracts whose fake updateOne ignores upsert

- Lesson: Keep a call-shape spec beside any in-memory port contract whose stand-in `updateOne` ignores `{ upsert: true }`.
- Why: On #6965, mutant X06 (adding `upsert` to the streak compare-and-set write) passed the in-memory contract and was caught in CI only by the call-shape spec.
- Source: #6965 (`notes/reviews/6965-65a452d.md`)
