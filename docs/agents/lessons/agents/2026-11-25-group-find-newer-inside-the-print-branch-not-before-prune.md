# Group -newer inside the print branch of find, never before -prune

- Lesson: Place `-newer` inside the printing branch of `find` (`\( prunes \) -prune -o \( -type f -newer M -print \)`), never before `-prune`.
- Why: In `find ROOT -newer M \( prunes \) -prune -o -type f -print`, `-newer M` binds only to the prune branch and every non-pruned file is printed.
- Source: #6982 (`notes/reviews/6982-7e09f1a.md`)
