# A two-at-once step asserts the outcome, not one interleaving

- Lesson: Two claims of one key can finish in more than one order. The command set and the loser's delivery state change with that order. The recording step asserts only what every order keeps: both answers are 201, one duplicate flag is false and one is true, both name the same claim key, one row is stored, and the provider is not called twice. It repeats that assertion. It does not retry until one recorded command set appears.
- Why: Replaying one pinned interleaving failed whenever the other legal order won. The port does not change that. The step on this branch is the recording's outcome check.
- Source: #6910
