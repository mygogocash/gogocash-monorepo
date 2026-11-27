# Recorded suites pin session, write-key, and null-source branches by answer

- Lesson: Seed `source`-less legacy rows with `$unset` or `collection.insertOne` (never `Model.create` alone), seed a matching decoy before the target in every write step after per-step isolation, and pin transaction membership with an abort-rollback or uncommitted-read step instead of `inSession` command tags alone.
- Why: PR #6895 review at `e734da2` found 18 command-only kills: `offers.create` filled `source: 'involve'` so B29 never hit `null`, per-step resets removed leftover decoys so B04 and D03–D06 fell back to command text, and committed transactions hid A21 and C01–C06 behind `inSession`.
- Source: #6895 Fix round 2 (#6398 Part 7a)
