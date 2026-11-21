# Store one row per odd _id kind through the raw driver

- Lesson: In an old-against-new probe of a port that carries ids as text, store one row per odd `_id` kind (number, fraction, object, Date, boolean, Decimal128, Long) through the raw driver. `insertOne({ _id: null })` silently mints an ObjectId.
- Why: On #6852 the PR's probe named one difference (a number id); a wider probe found six more kinds, and a Date id turned into a server-zone local string.
- Source: #6852 (odd _id kinds), 21 Nov 2026
