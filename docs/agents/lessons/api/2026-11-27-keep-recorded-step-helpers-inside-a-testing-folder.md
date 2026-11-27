# Keep recorded-step helpers inside a testing/ folder

- Lesson: Place recorded-step test helpers inside a `testing/` subfolder so `audit:mongo-feature-inventory` does not scan them as production code.
- Why: #6915's fix round 2 uncovered a High/CI finding where a recorded-step helper outside `testing/` was counted by the Mongo feature inventory as production code.
- Source: #6915 (`notes/lessons-inbox.md`)
