# Update stored-null markers with their values

- Lesson: When a PostgreSQL writer replaces a stored null with a concrete value, clear the stored-null marker in the same update by setting it to SQL `NULL`, not to `false`.
- Why: The #7213 quest stamp CHECK refuses the writer's new timestamp if it leaves the previous stored-null marker set, and it refuses `false` as a marker value.
- Source: #7213
