# Grep Jest received lines when classifying recorded-step kills with deep diffs

- Lesson: When a script classifies recorded-step kills into answer vs commands-only, grep the Jest `Received` diff lines for the changed fields rather than checking only whether the response header appears in the hunk.
- Why: On #6984, deep response body changes fell outside the diff hunk's context lines around the response header, causing the script to misclassify credential leaks P2 to P5 as commands-only.
- Source: #6984 (`notes/reviews/6984-7572afc-firstpass-b.md`)
