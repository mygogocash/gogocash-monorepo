# Grep recordings for <U+ placeholders as well as bytes above 127

- Lesson: Because the recorder stores non-ASCII characters as visible `<U+XXXX>` placeholders, also grep recordings for `<U+` rather than relying on a zero-bytes-above-127 scan alone to prove no non-ASCII data was seeded.
- Why: On #6821, step 54 sent an accented letter that serialized as `<U+00E9>` while every file still passed the high-byte scan.
- Source: #6821 (6821-a621f2e)
