# Read the save DTO before typing a Mongoose Number count as integer

- Lesson: Before a DDL slice types a Mongoose Number as integer, read the save DTO and the service for `@IsInt` and `@Max`, and probe a fraction and a value above 2147483647 through the real validation pipe. Use `exact_decimal` when the path stores any finite double, and `bigint` when it stores any integer.
- Why: `coupons.quantity` is `@IsNumber()` with no `@IsInt` or `@Max`, so the save path stores 2.5 and 3000000000. An integer column refuses both, and a numeric bind of 2.5 rounds it to 3. `usage_per_user` is `@IsInt()` with no `@Max`, so the same ceiling is reachable and a fraction is not.
- Source: #7221
