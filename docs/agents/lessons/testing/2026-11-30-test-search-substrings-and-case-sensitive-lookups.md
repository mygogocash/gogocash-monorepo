# Test search substrings and case-sensitive lookups

- Lesson: For case-insensitive substring search, seed a value that contains the needle within a longer string and test both case directions. For case-sensitive equality or `$in`, seed a case-variant decoy first and assert that it is excluded.
- Why: On #7321, whole-value regexes passed with exact-length fixtures, case-insensitive lookups passed without decoys, and folding only the stored value passed while every search needle was lowercase.
- Source: #7321 (binding findings M1, M2 and M3)
