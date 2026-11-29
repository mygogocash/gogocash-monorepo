# Keep write-time defaults in the API unless SQL defaults are explicitly required

- Lesson: A default listed among known differences describes Mongoose write behavior; it does not authorize a SQL DEFAULT. Pin the absence of defaults in the column catalog and read back an insert that omits those fields.
- Why: A SQL DEFAULT fills a missing field during a document copy and can make readers include rows MongoDB excludes.
- Source: #7215 (C1, fix round 3; coordinator ruling of 29 Nov 2026)
