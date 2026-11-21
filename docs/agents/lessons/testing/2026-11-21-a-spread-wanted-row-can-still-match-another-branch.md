# A spread wanted row can still match another branch

- Lesson: In a combined "each decoy fails one clause" test built by spreading a shared `wanted` object, check every field each row inherits. A row that overrides one search field still matches through the other branch.
- Why: On #6856, `countMembersPerTier`'s member 56 overrode `email` and kept `username: 'ann'` from `wanted`, so no row matched through the email branch alone.
- Source: #6856 (spread wanted), 21 Nov 2026
