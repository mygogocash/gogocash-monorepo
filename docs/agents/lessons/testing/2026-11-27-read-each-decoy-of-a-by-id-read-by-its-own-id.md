# Read each decoy of a by-id read by its own id

- Lesson: For a by-id read that also keeps the member scope and an expiry, store another member's row, a row that expires at the read time and a second live row of the member before the target, then read each decoy by its own id and expect null. The stand-in's matcher must evaluate the read's operators (`$gt` here), or the fake answers null for every read and pins nothing.
- Why: On #6891 dropping `user_id` (the member's privacy scope) or the expiry from `findActiveScreenshotJob` passed the shared contract on both stores. The stand-in compared `{ $gt: now }` by equality, so it never returned a screenshot job at all.
- Source: #6891 fix round 2
