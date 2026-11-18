# Do not spend probes on named-argument spellings of set_config

- Lesson: Do not spend probes on named-argument spellings of set_config: it has no parameter names in PostgreSQL 18.7 (proargnames is NULL), so set_config(setting_name => ...) fails with 42883.
- Why: A named-argument bypass of the standard_conforming_strings refusal looked possible in the #6725 re-check and was not.
- Source: #6725 ([6725-60532c3])
