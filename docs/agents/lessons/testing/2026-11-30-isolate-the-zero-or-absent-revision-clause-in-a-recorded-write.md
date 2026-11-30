# Isolate the zero-or-absent revision clause in a recorded write

- Lesson: For a compare-and-set that accepts revision zero or absence, seed a nonzero stored revision and keep the other predicates satisfied. Assert the conflict at the service boundary.
- Why: The quest media commit still matched every existing answer when its config revision clause was dropped or its revision and freeze clauses were flattened into one `$or`. The new decoy makes both mutations return success where the caller expects 409.
- Source: #7301
