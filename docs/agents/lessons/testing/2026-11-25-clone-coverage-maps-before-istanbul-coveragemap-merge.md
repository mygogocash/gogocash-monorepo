# Clone input maps with structuredClone before istanbul CoverageMap.merge

- Lesson: Clone plain coverage-map objects (`structuredClone`) before passing them to `istanbul`'s `CoverageMap.merge` whenever anything else reads those inputs afterward.
- Why: `CoverageMap.merge` keeps references to the plain objects it receives and rewrites them on the next merge — an uncloned verification script corrupted shard 1's maps and caused 33 false errors on `#6994`.
- Source: #6994 (`notes/reviews/6994-a885155.md`)
