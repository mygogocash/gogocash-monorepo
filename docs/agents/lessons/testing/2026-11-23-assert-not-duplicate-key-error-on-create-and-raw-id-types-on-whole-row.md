# Assert not.toBeInstanceOf(DuplicateKeyError) on store-down creates and raw types on whole rows

- Lesson: When a port's store-down test asserts only that a create rejects, add `not.toBeInstanceOf(DuplicateKeyError)` and add a raw-type check for any row "held whole", because a shared contract comparing ids as strings cannot distinguish an `ObjectId` from hex text.
- Why: In #6888, mapping every create error to a duplicate and copying brands through `plainRows` passed both the fake and MongoDB contracts and died only in the adapter spec and recordings.
- Source: #6888 (6888-0992b19.md), 23 Nov 2026
