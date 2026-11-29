# `it.each` fills each `%s` from the row in order, so order the cells as the title reads them

- Lesson: Jest fills the `%s` placeholders of an `it.each` title from the row's cells in order. A boundary table `[label, offsetMs, expected]` titled `'a lease ending %s: taken is %s'` prints the offset (`taken is 1`, `thawed is -899999`), so the title contradicts what the test checks. Put the cells in the order the title reads them (`[label, expected, offsetMs]`). A mutant run that checks each kill by the test's name finds it: the kill lands, but on a name the table never prints.
- Why: in #6465 Part 7a's first mutant run, 8 of 43 mutants were killed by "another test" because their named kills said `taken is false` while the titles said `taken is 1`; reordering 17 rows in 5 tables made all 43 kills land on their named tests.
- Source: #6465 Part 7a
