# A stand-in matches an array field by element

- Lesson: When a port filter compares an array field (`countries_iso: { $in: ['TH', 'GLOBAL'] }`), the stand-in matches if any element is in the list, the same way MongoDB does. Comparing the whole array to one code drops every row the real store keeps. When one field carries two operators (`$exists` and `$ne`), both have to hold: `$ne` alone still matches a missing field, so a skip-missing mutant survives the CI leg.
- Why: The programme-rules report filter spreads `globalOrCountryIsoClause`. The first stand-in kept only the `is_global: true` branch, so the Thailand, GLOBAL and INTERNATIONAL rows disappeared on the CI leg and the contract looked red while MongoDB was green. Treating `$ne` before `$exists` then let `{ $exists: true, $ne: true }` keep a row that has no `disabled`.
- Source: #6396
