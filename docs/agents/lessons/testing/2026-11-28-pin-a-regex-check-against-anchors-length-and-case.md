# Pin a regex CHECK against anchors, length and case

- Lesson: A 24-hex CHECK is pinned by a 23-hex value, a 25-hex value, a 24-hex value with a leading character, a 24-hex value with a trailing character, and an uppercase value. Each refusal names the SQLSTATE and the constraint, and the rows already stored stay.
- Why: A schema spec that tried only `not-an-id` let four loosened checks survive: uppercase hex, an unanchored pattern, and a length of 23 to 25.
- Source: #7221
