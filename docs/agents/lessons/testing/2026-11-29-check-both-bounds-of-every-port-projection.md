# Check both bounds of every port projection

- Lesson: For each projected read, refuse extra keys and assert that every selected key has its stored value. Seed every selected field with a non-default value.
- Why: The programme-rules contract refused extra keys, so either store could drop `source`, `countries_iso`, `cashback_allowed`, or `_id` and still pass. A dropped `source` makes the go-live gate read another programme's rules.
- Source: #7125
