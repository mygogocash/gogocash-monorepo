# Mutate every JS disjunction arm and seed a missing key for undefined

- Lesson: After a fix round adds data for one named arm of a predicate, mutate every arm of the disjunction; for `=== 'involve' || === null || === undefined`, seed a row stored with no `source` key rather than a twin.
- Why: On #6812, after step 97 added the `null` arm, dropping the `undefined` arm still passed 252 of 252 because a twin was matched via `$in: [.., null]`.
- Source: #6812 (6812-eeab13f-r2)
