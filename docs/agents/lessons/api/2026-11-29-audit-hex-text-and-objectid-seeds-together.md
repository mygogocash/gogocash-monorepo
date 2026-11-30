# Audit hex text and ObjectId seeds together

- Lesson: When mapping an ObjectId filter into SQL, check for recordings that store the same hex value as text and as an ObjectId. Verify both matches and unique keys.
- Why: #7221's offer read distinguishes IDs by BSON type. A #7228 fixture inserts both forms, which collide under a SQL text-only key.
- Source: #7221, #7228
