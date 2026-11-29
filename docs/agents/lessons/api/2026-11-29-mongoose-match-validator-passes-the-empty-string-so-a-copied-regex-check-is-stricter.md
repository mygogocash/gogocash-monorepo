# Mongoose's match validator passes the empty string, so a copied regex CHECK is stricter

- Lesson: Mongoose's `match` validator passes `''` and null (mongoose 9.11.4 `lib/schema/string.js:548`), so a CHECK that copies a Mongoose regex (`~ '^...'`) refuses an empty string that the schema accepts: allow it, or list it as a known difference.
- Why: #7220's `client_version` CHECK did this, and #7228's known differences said the `match` rule refuses the empty string.
- Source: #7220 (`notes/reviews/7220-ee7cd07.md`); also #7228 (`notes/reviews/7228-97fbabf.md`)
