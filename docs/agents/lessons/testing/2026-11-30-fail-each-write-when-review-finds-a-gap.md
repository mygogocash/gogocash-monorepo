# Fail each write when review finds a gap

- Lesson: When review finds a missing failure case in a multi-write flow, walk the other reachable writes and give each one its own failure case. Use a validator that accepts the earlier writes and rejects the document produced by the targeted write.
- Why: Fixing only the missing OTP verification case left the wrong-guess counter and lock errors untested. Swallowing either error returned `false` and the replay passed. Separate refusals pin both the propagated error and what was persisted before it.
- Source: #7293 (M1)
