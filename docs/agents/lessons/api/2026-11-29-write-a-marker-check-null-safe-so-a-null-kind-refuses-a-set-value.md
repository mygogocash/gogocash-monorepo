# Write a marker CHECK NULL-safe, so a NULL kind refuses a set value instead of passing

- Lesson: Write each kind-and-value marker CHECK NULL-safe, as `(<branches>) IS TRUE`, as `COALESCE(<branches>, false)`, or by pairing the columns as `(x IS NULL) = (x_kind IS NULL)`, and pin a "value with a NULL kind" refusal.
- Why: In #7223 an OR of AND marker CHECKs evaluated to NULL, not false, when the kind was NULL, so `INSERT (id, name, icon_key)` stored 'gadgets' past the icon enum. In #7225 the OR of `kind = 'x' AND col IS NOT NULL` branches did the same, so its `market_kind` and `enabled_kind` CHECKs accepted a TH banner marked "market not stored".
- Source: #7223 (`notes/reviews/7223-4fd0c5f.md`); also #7225 (`notes/reviews/7225-51b2af6.md`)
