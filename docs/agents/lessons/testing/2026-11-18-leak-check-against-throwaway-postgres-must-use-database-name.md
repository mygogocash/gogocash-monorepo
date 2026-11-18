# A leak check against the throwaway Postgres must use a database name other than the default postgres

- Lesson: A leak check against the throwaway Postgres must use a database name other than the default postgres, which labels such as [postgres pool] contain.
- Why: #6696 review's post-connect probe flagged every printed view until the database was renamed.
- Source: #6696 ([6696-3349fea])
