# When a fake's `toObject()` stands for a schema's defaults

- Lesson: When a fake's `toObject()` stands for a schema's defaults, read the defaults from the schema instead of listing some of them.
- Why: A real `listClaims` row of the claim schema holds 17 default fields (nulls, empty arrays, `schema_version`); the fake fills 5 and the port's comment names 3.
- Source: #6783 ([6783-5d68e69])
