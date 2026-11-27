# Seed each stored row in the full shape its writer gives it

- Lesson: Build a seeded row from the code that writes it, not from the keys one read looks up: every field the schema requires, the timestamps and `__v` of a Mongoose `create`, the kind fields of a replay, and for a row another path writes (an operator compensation) that path's copy of its source row plus its own fields. A fixture helper that takes the prepared job and the transition keeps the values the code would write. A hand-made row that holds only the lookup keys drops out of every other predicate, so it pins nothing.
- Why: On #6905 step 68 stored its replay event with only `event_key`, `quest_id` and `conversion_id`, and step 66 stored its natural event the same way, so the compensation count could never see either. With every stored event in its writer's shape (fix round 3), OWN3 fails step 68 by an answer, and K4 fails 66 and 68 as well as 79.
- Source: #6905
