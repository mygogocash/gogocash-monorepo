# Probe text-id ports with an ObjectId in every field the service or caller type-checks

- Lesson: When a port converts ObjectIds to text, probe old against new with an `ObjectId` in every field the service or its caller type-checks (`typeof`, item filters), not only in fields serialized as JSON.
- Why: On #6820, `pickCommerceOrder` dropped an `ObjectId` order item that `main` exported as `{}`, and the export's email guard treated an `ObjectId` email as a string.
- Source: #6820 (6820-292d307)
