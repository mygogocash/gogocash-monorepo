# Anchored exact-match RegExp filters need substring lookalike decoys

- Lesson: When a contract test pins an anchored exact-match RegExp filter (`^(thailand|th)$`), store lookalike decoys that contain a token as a prefix, suffix, or interior substring (`Thailandia`, `South`, `Netherlands`) in every read test using that filter; another country alone (`Vietnam`) kills dropping the predicate, not dropping `^` or `$`.
- Why: In #6908 (`f9901d9`), removing the `^`/`$` anchors from the shop country RegExp (`O9`) passed both the stand-in and MongoDB port contracts and all 38 recorded answers because the contracts only seeded `Vietnam` and a missing country.
- Source: #6908 (review `6908-f9901d9.md` N1)
