# Mutate shared scope helpers alongside the adapter's own filter lines

- Lesson: When a contract claims one row per disjunction branch, mutate the shared scope helpers called by the adapter (such as `marketScopeFilter` and `globalOrCountryIsoClause`) in addition to the adapter's own filter lines.
- Why: On #6819 first pass, all 50 adapter-line mutants died, and a 9-mutant 10 s session on the shared helpers uncovered the coverage gap.
- Source: #6819 (6819-fb53cef-firstpass)
