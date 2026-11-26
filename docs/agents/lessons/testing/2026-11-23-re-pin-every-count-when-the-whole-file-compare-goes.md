# Re-pin every count when a staleness spec stops comparing the whole file

- Lesson: When a staleness spec stops comparing a committed whole-API file, re-pin every number that file carried from the committed rows: sum the shards by kind and compare with the scan's counts, as #6667's "a fresh scan counts what the committed rows add up to" does. The control is a sum-preserving mutant, such as swapping two counts: the old spec kills it, so the new one must too (#6979 M1).
- Why: After the transaction inventory moved to one shard per source file, the spec only checked that the three kinds summed to the site count. Swapping the opening and wrapper counts, or moving one count from wrapper to wrapper-caller, left that sum unchanged, so both mutants passed.
- Source: #6979
