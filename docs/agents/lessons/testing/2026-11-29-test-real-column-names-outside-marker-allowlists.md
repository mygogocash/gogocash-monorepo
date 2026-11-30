# Test real column names outside marker allowlists

- Lesson: In a marker key-list CHECK test, try a real column name that does not belong in the list as well as a fabricated name.
- Why: Adding merchant_id to either #7270 null_fields list passed all 60 schema tests. The snapshot caught both widened lists.
- Source: #7270
