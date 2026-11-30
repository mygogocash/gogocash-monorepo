# Update stored-null markers with their values

- Lesson: When a PostgreSQL writer replaces a stored null with a concrete value, clear the presence marker in the same update.
- Why: The #7213 quest stamp CHECK refuses the writer's new timestamp if it leaves the previous stored-null marker set.
- Source: #7213
