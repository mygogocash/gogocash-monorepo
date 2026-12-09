# A query on a field with trim and lowercase setters runs them, even inside $or

- Lesson: Mongoose casts a query value through the field's setters, also inside `$or`. `findOne({ $or: [{ brand_slug: slug }, { former_slugs: slug }] })` trims and lower-cases `slug` for `brand_slug` only; `former_slugs` has no setter, so that branch compares the slug as given. Pin both forms in the port contract (a padded, mixed-case slug that finds the brand slug; a former slug that matches only with its stored case), and make the fake store and any later adapter apply the setter on the one field that has it.
- Why: In #6464 Part 7 the public resolver read `' Alpha-Shop '` as `alpha-shop` on the real-MongoDB leg, while the same value against `former_slugs` stayed case-sensitive. A Postgres adapter that lower-cases the whole `$or`, or none of it, would change which brand a customer link opens.
- Source: #6464 (Part 7, PR B, `apps/api/src/brand/brand-detail-read.port.contract.ts`)
