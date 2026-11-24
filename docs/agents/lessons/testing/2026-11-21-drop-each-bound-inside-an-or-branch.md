# Drop each bound inside an $or, not only the operator

- Lesson: A pass that drops every clause also drops each bound inside an `$or` branch and each whole `$or`. An operator flip (`$lte` to `$lt`) is a different mutant.
- Why: On #6842 the 79-mutant pass had no mutant for the reserve ended branch's `reserved_until` or for the reserve's and the claim's whole `$or`; they were found pinned only by running them.
- Source: #6842 ($or bounds), 21 Nov 2026
