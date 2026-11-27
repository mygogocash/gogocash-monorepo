# Verify fake contract models evaluate every operator and stage the adapter sends

- Lesson: Before trusting a fake contract leg, check that the fake models evaluate every operator and stage the adapter sends (pipelines, `$in`, `$or`, `sort`, `returnDocument`); otherwise write each decoy test against MongoDB first.
- Why: On #6916 (M1), the fake aggregate returned every row and its filter omitted `$in` and `$or`, letting 32 of 41 adapter mutants pass both legs.
- Source: #6916 (`notes/reviews/6916-67e6b00.md`)
