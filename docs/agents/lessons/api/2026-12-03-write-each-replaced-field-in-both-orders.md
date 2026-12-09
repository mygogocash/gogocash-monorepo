# Write each replaced field in both orders

- Lesson: When a port write replaces a stored value, give each field its own pair of cases in the shared contract: a later value that sorts after the stored one, and one that sorts before it. One order proves only half of `$min` versus `$max` versus keep-first, and a per-field operator can pass the other half.
- Why: #7417's bounce details first had no replacement case, so a `$min` adapter and a keep-first fake both passed. Fix round 1 added both orders for `bounce_type` and `bounce_sub_type`, but its one case for `failed_reason` and `suppressed_type` wrote a smaller and a larger value, so a per-field `$min` on `failed_reason` and a per-field `$max` on `suppressed_type` still passed the fake. Round 2 writes the stored value back for each field.
- Source: #7417
