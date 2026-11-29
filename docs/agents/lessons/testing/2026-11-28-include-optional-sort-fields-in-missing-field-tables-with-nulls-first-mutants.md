# Include optional sort fields in missing-field tables with nulls-first mutants

- Lesson: Include optional sort fields in the missing-field table: store a row lacking the sort field inside the returned page or immediately off it, and run a "rows without the field first" mutant on the full read before slicing.
- Why: On `#6907`, step 14 (`sort=latest`) stored no row without `syncedAt`, so a nulls-first store passed all 38 steps on answers, while `deals` was pinned only incidentally by rows 911 and 912.
- Source: #6907 (`notes/reviews/6907-eacea9d-mythos.md`)
