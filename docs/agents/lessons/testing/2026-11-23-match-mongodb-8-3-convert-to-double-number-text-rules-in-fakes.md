# Accept +3, .5, and 5. in fake $convert-to-double rules and refuse spaces, hex, or commas

- Lesson: MongoDB 8.3.7's `$convert` to double parses `'+3'`, `'.5'`, and `'5.'` as numbers and answers `onError` for `' 4'`, `'4 '`, `''`, `'0x10'`, and `'1,000'`; a fake's number-text rule must accept the first three and refuse rather than guess the rest.
- Why: In the #6862 review probe on the points read, those exact texts summed to 1,126.85 on MongoDB, matching the PR's fake `NUMBER_TEXT` rule.
- Source: #6862 (6862-502d844.md), 23 Nov 2026
