# Pin a sort's tie-break with tie sets of three or four groups, not one pair

- Lesson: After a `$group`, pin each key of the sort with tie sets of three or four groups (two such sets in all), stored in a scrambled order, and run the mutant that drops the tie key on real MongoDB. One tied pair is not enough: MongoDB hands its groups to `$sort` in no promised order, and with one pair that order can be the sorted one.
- Why: In #6401 Part 8 the mutants that dropped `count` from the near-deadline and the no-answer sorts passed the MongoDB contract with one tied pair of groups and died only on the fake, whose groups come out in first-seen order. With a tie of four and a tie of three, both die on both stores.
- Source: #6401 Part 8 (`apps/api/src/ops-alert/daily-report.port.contract.ts`, `sortScenario`)
