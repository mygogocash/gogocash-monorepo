# Deduplicate linked MyCashback ids by `toHexString()` and require explicit audit script inputs

- Lesson: Deduplicate linked MyCashback ids on `id.toHexString()` keeping the first-seen entry, and never leave real member ids or empty email fallbacks as defaults in audit scripts.
- Why: Without hex-string normalization an uppercase 24-hex string and its ObjectId look like two accounts, and falling back to `{ email: '' }` when `EMAIL` is unset queries the wrong member.
- Source: #6322 (#3935)
