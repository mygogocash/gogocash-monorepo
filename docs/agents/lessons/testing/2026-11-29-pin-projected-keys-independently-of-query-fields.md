# Pin projected keys independently of query fields

- Lesson: Keep the expected keys in the shared port contract independent of the adapter's projection. Seed excluded fields on returned rows for each read that shares the projection.
- Why: A filter field can be present on a matching stored row and absent from the port response. The programme-rules contract let `partner_availability` through on both stores because one read allowed it and the other never seeded it.
- Source: #7125, first-pass finding M1, fix round 1.
