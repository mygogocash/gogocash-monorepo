# Seed already-released and other-provider decoys in release contracts

- Lesson: A release or delete port contract must seed both another member's row, another provider's row, and an already-released row, because filters on `user_id`, `provider`, or `released` are invisible when the only stored row matches them.
- Why: In `#6663`, `releaseActive` with `user_id`, `released: false`, or `provider` dropped still passed the contract and every unit spec.
- Source: #6663
