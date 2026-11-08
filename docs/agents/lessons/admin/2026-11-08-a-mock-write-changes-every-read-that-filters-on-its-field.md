# A mock write changes every read that filters on the field it writes

- Lesson: when a mock models an API write, find each field the API's `$set` changes, then grep the API's reads for filters on those fields (`{ disabled: false }`, `status: 'applied'`) and make the mock's matching reads answer the same way, with a test that writes and then reads.
- Why: the brand switch-off mock kept its record but still sent `disabled: false` and kept the brand in `GET /brand`, because the API's `$set: { disabled: true, switched_off }` was copied only in part. A test even pinned the wrong value, so the mock offered Group links and Create brand a brand the API hides.
- Source: #5705 (PR #5848 review round 1, M1)
