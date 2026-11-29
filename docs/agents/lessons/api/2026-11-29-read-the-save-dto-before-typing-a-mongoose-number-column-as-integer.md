# Read the save DTO before typing a Mongoose Number column as integer

- Lesson: Before typing a Mongoose Number count or position as `integer` in a DDL slice, read the save DTO and the service for `@IsInt` and `@Max`, and probe 2.5 and 3e9 through the real `ValidationPipe`.
- Why: For `coupons.quantity`, `UpdateCouponDto` `@IsNumber()` let both through, so `integer` refused them, or rounded 2.5 to 3 under a numeric bind (#7221). In #7225, `position integer` refuses positions that the admin rail save sends; #7192's precedent is `double precision`.
- Source: #7221 (`notes/reviews/7221-040ea7d.md`); also #7225 (`notes/reviews/7225-51b2af6.md`)
