# RolesGuard defaults missing role to viewer but rejects unknown role strings with 403

- Lesson: Remember when writing tests or recordings for `RolesGuard` that an absent role maps to `viewer` while an unknown non-empty role string returns 403, despite the header comment saying unknown maps to `viewer`.
- Why: Steps 011, 029, 030, 040, 041, 044, and 093 of `#6802` hit 403 on unknown role strings.
- Source: #6802 (6802-e834c88)
