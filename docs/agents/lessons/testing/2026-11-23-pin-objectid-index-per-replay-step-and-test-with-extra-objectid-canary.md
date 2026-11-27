# Pin ObjectId.index at the top of each replay() step and verify with an extra ObjectId canary

- Lesson: Reset `ObjectId.index` at the top of each `replay()` step rather than once in `beforeEach` of a single-`it` spec, and prove step isolation by minting one extra `ObjectId` in production code and verifying 0 recordings change.
- Why: In #6902, adding one `void new ObjectId()` broke 6 recordings (07, 18, 22, 23, 24, and 37) because `ObjectId.index` was not reset per step.
- Source: #6902 (6902-9908266.md), 23 Nov 2026
