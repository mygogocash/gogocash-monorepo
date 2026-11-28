# Probe a port's row shape with Model.hydrate(raw).toJSON() before claiming unchanged fields

- Lesson: Probe `Model.hydrate(raw).toJSON()` on the real Mongoose model before claiming a row shape keeps `id` or adds no schema defaults.
- Why: Mongoose 9.11.4's `toJSON()` drops the `id` virtual and adds roughly twenty schema defaults, contradicting claims in `#6926`'s PR text and a test name.
- Source: #6926 (`notes/reviews/6926-5300523.md`)
