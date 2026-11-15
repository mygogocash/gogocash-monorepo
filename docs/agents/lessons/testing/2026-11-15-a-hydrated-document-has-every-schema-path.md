# A hydrated Mongoose document has every schema path as a property

- Lesson: In a port contract over an adapter that returns hydrated documents (no `.lean()`), assert a field is absent with `expect(doc.field).toBeUndefined()` or on the raw stored row read outside the port, never with `expect(doc).not.toHaveProperty('field')`.
- Why: A hydrated document exposes each schema path as a getter, so `toHaveProperty('reward_points')` is true on a permit that never stored one, and the check fails against a correct adapter. The raw row (`connection.collection(...).find()`) is what proves the field was not written. Found in #6395 Part 5, where the permit adapter keeps the services' hydrated reads so the schema still casts `expires_at` and the timestamps.
- Source: #6395 Part 5 (`apps/api/src/ads/rewarded-ad-permit.port.contract.ts`)
