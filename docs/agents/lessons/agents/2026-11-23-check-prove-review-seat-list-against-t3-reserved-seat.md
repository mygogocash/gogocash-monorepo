# Check bin/prove-review seat selection so reviews stay off the T3 seat

- Lesson: Verify `bin/prove-review`'s seat list against the rule reserving T3's Orca seat so reviews never launch on the profile that T3 is actively using, or record explicitly when T3 has moved off that seat.
- Why: In #6873, `bin/prove-review` launched the review on the seat reserved for T3, causing the reviewer to share a login and usage window with T3.
- Source: #6873 (6873-ec343af.md), 23 Nov 2026
