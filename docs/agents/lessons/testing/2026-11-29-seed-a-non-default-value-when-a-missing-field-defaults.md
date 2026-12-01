# Seed a non-default value when a missing field defaults

- Lesson: Seed recordings with both the default and a different value for any field the service defaults when it is missing.
- Why: Every programme-rules recording set `source` to `involve`, which `programmeKeyOf` also used when `source` was missing. Dropping the field only changed the MongoDB command log. Stage 2 recorded specs compare answers without MongoDB commands.
- Source: #7125
