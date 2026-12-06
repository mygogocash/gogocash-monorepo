# Mongoose match accepts an empty string

- Lesson: Mongoose's match validator passes '' (mongoose/lib/schema/string.js), so a `~ '^...'` CHECK copied from a `match` rule is stricter than MongoDB by the empty string. List that, or do not copy the match into a CHECK.
- Why: #7228's known differences said the match refuses a non-https URL on a document save. The match returns true for null and ''.
- Source: #7228
