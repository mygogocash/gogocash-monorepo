# A freshness-window fixture carries a fresh `iat` beside an old `auth_time`

- Lesson: When a spec refuses a token because its `auth_time` is too old, every stale-token fixture must set `iat` to now (`Math.floor(Date.now() / 1000)`) and keep `auth_time` old. Then break the guard to `iat ?? auth_time` and expect the spec to go red.
- Why: A fixture with only `auth_time` does not model the token the rule blocks (a refreshed token with an old `auth_time` and a fresh `iat`). In #5842 the `iat ?? auth_time` mutant survived 373 link-guard tests and 263 registration-guard tests.
- Source: #5842 (review round 2, L1)
