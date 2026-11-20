# A $group on a missing field is not the null group, and two groups named alike answer at random

- Lesson: In an aggregation expression `{ $eq: ['$field', null] }` is false when the field is missing, so a `$cond` that maps null to a name leaves rows with no field in a group of their own (`_id: null`). If the code then names both groups alike (`String(_id || 'involve')`) and keeps them in a `Map`, the answer is whichever group `$group` returned last, which changes from run to run. Record the missing-field rows alone, leave the mixed case out of the recordings (it cannot replay), and report it.
- Why: In #6402 Part 36 `GET /admin/affiliate/catalog-coverage` answered Involve's count from the Involve rows on one run and from the rows with no `source` on the next; the step was dropped and the defect named in the PR body.
- Source: #6402 (Part 36)
