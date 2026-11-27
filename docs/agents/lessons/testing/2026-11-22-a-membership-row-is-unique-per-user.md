# A membership row is unique per user

- Lesson: `memberships` has a unique index on `user_id`, so a second row for the same user cannot be inserted, and another user's row is a `user_id` decoy, not a `tier_id` one. Pin `tier_id` with a negative probe instead: the member's one row holds tier A, the read asks for tier B, and the answer must be null.
- Why: The award-port contract seeded two memberships for one member so a dropped `tier_id` would return the wrong one. Mongo refused the second insert with E11000 on `uniq_membership_user_id`; the fake had no such index, so the same seed passed there. Its replacement, another user's row, left `tier_id` unpinned until the review's mutant A7 showed it (#6921 fix round 1, L1).
- Source: #6921
