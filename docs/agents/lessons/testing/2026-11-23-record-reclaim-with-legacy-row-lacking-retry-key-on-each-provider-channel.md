# Record failed-claim reclaims using a legacy row with no retry key on each provider channel

- Lesson: Record a reclaim of a failed claim on every provider channel using a legacy row that lacks a retry key so the hand-off of the minted key to the provider call is observed.
- Why: In #6894, an in-app reclaim could not observe the minted key hand-off, letting the mutant "reclaim answers with the row read earlier" survive 42 of 42 tests.
- Source: #6894 (6894-9240450.md), 23 Nov 2026
