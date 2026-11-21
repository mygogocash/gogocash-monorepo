# List every copy of a helper a fix changes

- Lesson: When a fix changes a helper that several recorded specs copy, list the other copies in the PR and say why each needs no change, or share the helper.
- Why: On #6826 `function exact(` is in 5 support-inbox specs, and only the route spec got the `toBSON` branch; the member chat copy is safe only because its 15 recordings hold no subdocument.
- Source: #6826 (support-inbox copies), 21 Nov 2026
