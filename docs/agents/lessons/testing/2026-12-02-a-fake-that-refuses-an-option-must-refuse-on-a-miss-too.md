# A fake that refuses an option must refuse on a miss too

- Lesson: When an in-memory model refuses a query option it does not model (a `select` exclusion, a projection value), check the option before it looks for a row. A refusal placed after the row lookup is skipped whenever the lookup finds nothing, so the guard looks present and is not. Pin the refusal with a case that runs on a miss and on a hit.
- Why: In #7378 the in-memory `findOne` returned `null` on a miss before it read the select, so `select: 'offer_name -_id'` was refused only when a programme matched, and removing the refusal was not caught by the CI leg.
- Source: #7378, binding review N11 (fix round 3)
