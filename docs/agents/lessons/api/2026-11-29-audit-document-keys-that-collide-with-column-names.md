# Audit document keys that collide with column names

- Lesson: During a DDL seed survey, look for undeclared document keys sharing a name with a mapped SQL column.
- Why: A fee-rate fixture stored its own id besides `_id`. The SQL id maps `_id`, so the fixture's extra value needs its own slot in extra.
- Source: #7212
