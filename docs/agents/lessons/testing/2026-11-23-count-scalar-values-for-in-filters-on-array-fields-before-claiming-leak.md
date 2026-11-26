# Count scalar market values before calling an array-$in recorded match a leak

- Lesson: A `$in` filter on an array-valued field legitimately returns rows whose array contains at least one allowed value alongside others; inspect and count scalar values before reporting a region filter leak.
- Why: In #6875 step 162, rows holding `["MY","VN"]` matched `{ $in: ["TH","VN","PH","LA"] }` and looked like a `MY` leak until scalar market values were printed.
- Source: #6875 (6875-9e1416c-donecheck.md), 23 Nov 2026
