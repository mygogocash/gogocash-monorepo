# Send a non-default value against a seeded row to kill a schema-defaulted field mutant

- Lesson: A mutant that drops a field write whose schema default equals the value the step sends is only a command-text kill: Mongoose puts the default into `$setOnInsert`, so the row and the HTTP answer do not change; add a step that sends the non-default value (`screenshotRecoveryEnabled: false` against schema default `true`) to a seeded live row.
- Why: #6890 P34 at `559c91b` failed step 54 (`54-settings-upsert-full-create`) only in `findAndModify.update` (`effects.commands`), while status, body, and `rows:gogosense_user_settings` were unchanged.
- Source: #6890 (`notes/reviews/6890-559c91b.md`)
