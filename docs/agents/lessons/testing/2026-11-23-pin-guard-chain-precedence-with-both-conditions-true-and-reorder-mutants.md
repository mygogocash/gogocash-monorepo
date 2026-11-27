# Pin guard-chain precedence with pair steps where both refusals hold and reorder mutants

- Lesson: In a guard or refusal chain (such as scope, own address, value check), run reorder mutants moving later refusals earlier and add one step per pair where both conditions are true so status splits (such as 400 vs 403) cannot leak confirm-or-deny information.
- Why: In #6880 `update-user`, moving the mobile check ahead of `assertInScope` or own-address passed all 375 steps and 10 unit tests because no step triggered two refusals at once.
- Source: #6880 (6880-90257c2-opus.md, 6880-90257c2.md), 23 Nov 2026
