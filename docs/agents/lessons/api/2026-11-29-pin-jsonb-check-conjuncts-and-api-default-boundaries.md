# Pin JSONB CHECK conjuncts and keep API defaults out of DDL

- Lesson: Give each JSONB type guard and regex anchor an answer-level schema test whose input passes neighboring guards (a 24-digit JSON number isolates an id string guard), and verify omitted columns remain NULL when Mongoose defaults belong to the API.
- Why: A schema snapshot records the CHECK function call rather than its body, so missing guards can survive drift checks; SQL defaults can also turn missing switch flags into rows that equality-filtered readers include.
- Source: #7214 (fix round 2, M1 and L2)
