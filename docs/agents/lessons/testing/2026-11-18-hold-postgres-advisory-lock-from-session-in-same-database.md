# Hold a Postgres advisory lock from a session in the SAME database as the code under test

- Lesson: Hold a Postgres advisory lock from a session in the SAME database as the code under test: advisory locks are keyed per database.
- Why: My probe's lock holder sat in database "postgres" while the command ran in another one, so the "locked" case applied every file and exited 0.
- Source: #6736 ([6736-35115e9])
