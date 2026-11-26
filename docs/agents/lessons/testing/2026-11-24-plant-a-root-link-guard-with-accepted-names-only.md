# Seed a root-link guard plant with accepted filenames only

- Lesson: When planting a test for a directory walker's root-symlink guard, put only filenames the walker accepts (such as `.json` files) inside the outside target directory.
- Why: On #6979 round-2 re-check (plant f), a stray `keep.txt` made the walker throw `shard file must end in .json` first, so the test still passed with the root-link check removed; with `.json` files only, that mutant wrote 62 shards through the link and deleted an outside file.
- Source: #6979 (`notes/reviews/6979-75a2933.md`)
