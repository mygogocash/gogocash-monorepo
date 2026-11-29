# Pin Postgres column types in the catalog and bind without a domain cast

- Lesson: A schema spec pins every column with `format_type(atttypid, atttypmod)`, and it binds a value with no cast to that column's domain. A `$n::exact_decimal` cast runs the domain CHECK itself, so NaN and Infinity stay refused after the column becomes `numeric` or `double precision`. `timestamp` in place of `timestamptz` survives under `TZ=UTC` and dies only under `TZ=Asia/Bangkok`, so the catalog pin is the one that holds in either zone. A `bigint` pin needs a stored id above 2147483647, because the small fixtures fit in `integer`.
- Why: On #7222 the schema spec was 18 of 18 green with `cashback_rate` changed to `numeric` or `double precision`, and with each `bigint` changed to `integer`.
- Source: #7222
