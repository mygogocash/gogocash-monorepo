# A membership row is unique per user

- Lesson: `memberships` has a unique index on `user_id`. A tier decoy for that read is another user's row. A second row for the same user cannot be inserted.
- Why: The award-port contract seeded two memberships for one member so a dropped `tier_id` would return the wrong one. Mongo refused the second insert with E11000 on `uniq_membership_user_id`. The fake has no such index, so the same seed passed there.
- Source: #6921
