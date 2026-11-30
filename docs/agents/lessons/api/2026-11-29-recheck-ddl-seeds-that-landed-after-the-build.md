# Recheck DDL seeds that landed after the build

- Lesson: During a DDL review or a recording fix, compare current main's fixtures with the table and name newly incompatible steps in the reader handoff.
- Why: #7252 added a null-versus-missing split the brands table cannot represent. #7263 was built before #7255 added a sparse terms revision that the new table refuses.
- Source: #7252, #7263
