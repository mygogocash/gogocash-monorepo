# Probe an unbounded @IsInt() past bigint before typing the column

- Lesson: Before typing an `@IsInt()` count with no `@Max` as `bigint`, probe `"9999999999999999999"` and `"9223372036854775807"` through the real `ValidationPipe`. `normalizeStrictNumber` turns them into JavaScript numbers that pass `Number.isInteger`, and `bigint` refuses both with SQLSTATE `22003`. Use `exact_decimal`.
- Why: `coupons.usage_per_user` is `@IsInt() @Min(1)` with no `@Max`. A `bigint` column stored 3000000000 and still refused the values the save path accepts once JavaScript rounds them to 2^63 and 1e19.
- Source: #7221
