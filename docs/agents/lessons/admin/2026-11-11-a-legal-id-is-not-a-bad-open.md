# A word of letters, digits, `_` and `-` is a legal `open` id

- Lesson: To prove `useAddressView` strips a bad `open`, the value has to fail `/^[A-Za-z0-9_-]{1,64}$/`. `not-an-email` matches, so the kit leaves it. Use an email or another character the pattern refuses.
- Why: The program-rules page test waited for `open=not-an-email` to leave the address, and it never did, because that word is a legal record id.
- Source: #5707
