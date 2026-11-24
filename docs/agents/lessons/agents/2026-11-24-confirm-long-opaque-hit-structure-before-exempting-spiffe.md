# Confirm a long opaque secret-scan hit by structure before exempting spiffe://

- Lesson: When a leak scan's long-opaque-run rule (120 or more base64-like characters) fires on a long branch name in a SPIFFE `sub` claim, verify the hit by its prefix, length and line without printing the value, then exempt only the `spiffe://` URI and rescan.
- Why: On the #6976 dispatch run, a long branch name inside a `spiffe://` `sub` claim triggered the 120-char opaque-run secret check.
- Source: #6976 (dispatch run, coordinator inbox)
