# Write what the store really does into the port doc and its types

- Lesson: When a port wraps a store call, its doc and row types must state what the store does, not what the port would like. An upsert stamps the schema's `updatedAt` on a match, and a caller-chosen select can drop `_id`. Document the first and pin it on the real server, where a fake that strips Mongoose fields cannot see it. Give the second a row type with no promised `_id`, and make the fake refuse an exclusion select rather than answer it wrongly.
- Why: In #7378 the port said a matched import "changes nothing" while Mongoose moved `updatedAt`, and its read type promised an `_id` that `select: 'offer_name -_id'` removes.
- Source: #7378, CodeRabbit review comments CR3 and CR4 (fix round 2)
