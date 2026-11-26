# Match credential values on changed diff lines rather than field key names

- Lesson: When a review script scans recorded-step diffs for leaked credentials, match credential values on changed diff lines rather than field key names.
- Why: On #6984 first pass, grepping for key names matched `"withdrawalPassword": 0` inside the query projection text of the `wire` effect rather than actual leaked rows.
- Source: #6984 (`notes/reviews/6984-7572afc-firstpass.md`)
