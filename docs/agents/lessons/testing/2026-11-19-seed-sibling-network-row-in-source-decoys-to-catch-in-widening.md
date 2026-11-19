# Seed a sibling-network decoy row for every source filter test

- Lesson: Include a row from the sibling network in every `source` decoy (`manual` for Involve offer reads, `involve` for manual reads) so contracts catch `$in` widening.
- Why: Four `$in` / `source` widening mutants in `#6801` died only on command specs and passed both port contracts because no sibling-network decoy existed.
- Source: #6801 (6801-fbdc266)
